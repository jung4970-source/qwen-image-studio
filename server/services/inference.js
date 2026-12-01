import fs from 'node:fs';
import path from 'node:path';
import { MODEL_PRESETS, TMP_DIR, ensureDirectories } from '../config.js';
import { generateTestImageFrame } from './video.js';
import { unloadOllamaModels } from './ollama.js';

async function probeUrl(url, paths = ['/v1/models', '/health', '/']) {
  const base = (url || '').replace(/\/+$/, '');
  if (!base) return { online: false, url: base };

  for (const suffix of paths) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2500);
      const res = await fetch(`${base}${suffix}`, { signal: controller.signal });
      clearTimeout(timer);
      if (res.status < 500) {
        return { online: true, url: base, httpStatus: res.status };
      }
    } catch {
      // try next path
    }
  }
  return { online: false, url: base };
}

export async function checkInferenceStatus(settings) {
  if (settings.provider === 'sd-server') {
    const primary = await probeUrl(settings.sdServerUrl, ['/v1/models', '/sdapi/v1/sd-models', '/']);
    if (primary.online) {
      return { online: true, provider: 'sd-server', endpoint: primary.url };
    }
    if (settings.sdFallbackUrl && settings.sdFallbackUrl !== settings.sdServerUrl) {
      const fallback = await probeUrl(settings.sdFallbackUrl, ['/v1/models', '/sdapi/v1/sd-models', '/']);
      if (fallback.online) {
        return { online: true, provider: 'sd-server', endpoint: fallback.url };
      }
    }
    return {
      online: false,
      provider: 'sd-server',
      endpoint: settings.sdServerUrl,
      hint: '모델을 다운로드한 뒤 docker compose --profile gpu up -d 명령으로 GPU 서버를 시작하세요.',
    };
  }

  if (settings.provider === 'comfyui') {
    const res = await probeUrl(settings.comfyuiUrl, ['/system_stats', '/']);
    return {
      online: res.online,
      provider: 'comfyui',
      endpoint: settings.comfyuiUrl,
      hint: res.online ? null : 'ComfyUI 서버(기본 8188 포트)가 실행 중인지 확인하세요.',
    };
  }

  // openai-compatible
  try {
    const u = new URL(settings.openaiEndpoint);
    const origin = `${u.protocol}//${u.host}`;
    const res = await probeUrl(origin, ['/v1/models', '/api/tags', '/']);
    return {
      online: res.online,
      provider: 'openai-compatible',
      endpoint: settings.openaiEndpoint,
      hint: res.online ? null : '지정한 OpenAI 호환 이미지 API 서버에 연결할 수 없습니다.',
    };
  } catch {
    return {
      online: false,
      provider: 'openai-compatible',
      endpoint: settings.openaiEndpoint,
      hint: '올바른 엔드포인트 URL을 입력하세요.',
    };
  }
}

async function resolveSdServerBase(settings) {
  const status = await checkInferenceStatus({ ...settings, provider: 'sd-server' });
  if (!status.online) {
    throw new Error(
      `Qwen-Image-2.1 GPU 서버(sd-server)에 연결할 수 없습니다 (${settings.sdServerUrl}). ` +
        '모델·Docker 설정 탭에서 모델 다운로드 후 "docker compose --profile gpu up -d"를 실행하거나, 파이프라인 테스트 모드를 켜서 UI/영상 합성을 먼저 테스트할 수 있습니다.',
    );
  }
  return status.endpoint.replace(/\/+$/, '');
}

async function generateViaSdServerNativeAsync({
  base,
  prompt,
  negativePrompt,
  width,
  height,
  steps,
  cfgScale,
  seed,
  sampler,
  sigmas,
  flowShift,
  referenceImageBuffer,
  strength,
  onProgress,
}) {
  const sampleParams = {
    sample_steps: Number(steps),
    sample_method: sampler || 'euler',
    guidance: {
      txt_cfg: Number(cfgScale),
    },
  };
  if (flowShift !== null && flowShift !== undefined && flowShift !== '') {
    sampleParams.flow_shift = Number(flowShift);
  }
  if (sigmas) {
    // Support preset string or numeric array if accepted
    const parsedSigmas = String(sigmas)
      .split(',')
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n));
    if (parsedSigmas.length > 0) {
      sampleParams.custom_sigmas = parsedSigmas;
    }
  }

  const payload = {
    prompt,
    negative_prompt: negativePrompt || '',
    width: Number(width),
    height: Number(height),
    seed: Number(seed),
    batch_count: 1,
    output_format: 'png',
    vae_tiling_params: { enabled: true },
    sample_params: sampleParams,
  };

  if (referenceImageBuffer) {
    payload.init_image = `data:image/png;base64,${referenceImageBuffer.toString('base64')}`;
    payload.strength = Number(strength ?? 0.65);
  }

  const submitRes = await fetch(`${base}/sdcpp/v1/img_gen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (submitRes.status === 404) {
    return null; // Older sd-server without /sdcpp/v1/img_gen -> trigger fallback
  }

  if (!submitRes.ok) {
    const errText = await submitRes.text().catch(() => '');
    throw new Error(`sd-server 작업 제출 오류 (${submitRes.status}): ${errText.slice(0, 300)}`);
  }

  const submitted = await submitRes.json();
  const jobId = submitted?.id;
  if (!jobId) {
    throw new Error('sd-server에서 작업 ID를 반환하지 않았습니다.');
  }

  const pollPath = submitted.poll_url || `/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`;
  const startMs = Date.now();

  if (typeof onProgress === 'function') {
    onProgress({ fraction: 0.04, stage: 'Qwen3-VL 프롬프트 인코딩 및 모델 준비 중...' });
  }

  // Poll up to 15 minutes for slow/large renders
  for (let attempt = 0; attempt < 1500; attempt += 1) {
    await new Promise((r) => setTimeout(r, 600));
    const pollRes = await fetch(`${base}${pollPath}`, { cache: 'no-store' });
    if (!pollRes.ok) {
      const errText = await pollRes.text().catch(() => '');
      throw new Error(`sd-server 진행 상태 조회 오류 (${pollRes.status}): ${errText.slice(0, 200)}`);
    }

    const st = await pollRes.json();
    const prog = st?.progress || {};
    const elapsedSec = Math.max(1, Math.round((prog.elapsed_ms || Date.now() - startMs) / 1000));

    if (typeof onProgress === 'function' && (st.status === 'queued' || st.status === 'generating')) {
      if (st.status === 'queued') {
        onProgress({
          fraction: 0.03,
          stage: `대기열 순서 #${(st.queue_position ?? 0) + 1} 대기 중... (${elapsedSec}초 경과)`,
        });
      } else if (prog.stage === 'sampling' && prog.total > 0) {
        const doneSteps = Number(prog.completed || 0);
        const totalSteps = Number(prog.total);
        const stepFrac = Math.min(1, doneSteps / totalSteps);
        const stageMs = Number(prog.stage_elapsed_ms || 0);
        const etaSec =
          doneSteps > 0 && doneSteps < totalSteps
            ? Math.ceil(((stageMs / doneSteps) * (totalSteps - doneSteps)) / 1000)
            : 0;
        const etaTxt = etaSec > 0 ? ` · 남은 예상 약 ${etaSec}초` : '';
        onProgress({
          fraction: 0.28 + stepFrac * 0.62,
          stage: `이미지 생성 중 · Step ${doneSteps}/${totalSteps}${etaTxt} (${elapsedSec}초 경과)`,
        });
      } else if (prog.stage === 'vae_decode') {
        onProgress({
          fraction: 0.92,
          stage: `VAE 고해상도 디코딩 중... (${elapsedSec}초 경과)`,
        });
      } else if (prog.stage === 'encoding') {
        onProgress({
          fraction: 0.97,
          stage: `PNG 이미지 인코딩 중... (${elapsedSec}초 경과)`,
        });
      } else if (prog.stage === 'preparing') {
        onProgress({
          fraction: 0.26,
          stage: `잠재 공간(Latent) 초기화 중... (${elapsedSec}초 경과)`,
        });
      } else {
        // waiting / text encoding
        const prepFrac = 0.05 + 0.19 * (1 - Math.exp(-elapsedSec / 14));
        onProgress({
          fraction: prepFrac,
          stage: `Qwen3-VL 프롬프트 인코딩 · 모델 준비 중... (${elapsedSec}초 경과)`,
        });
      }
    }

    if (st.status === 'completed') {
      const img = st?.result?.images?.[0] || st?.images?.[0];
      if (img?.b64_json) return Buffer.from(img.b64_json, 'base64');
      if (typeof img === 'string') return Buffer.from(img, 'base64');
      if (img?.url) {
        const dl = await fetch(img.url.startsWith('http') ? img.url : `${base}${img.url}`);
        if (!dl.ok) throw new Error(`생성 이미지 다운로드 실패 (${dl.status})`);
        return Buffer.from(await dl.arrayBuffer());
      }
      throw new Error('sd-server 완료 응답에서 이미지 데이터를 찾지 못했습니다.');
    }

    if (st.status === 'failed' || st.status === 'cancelled') {
      const msg =
        (typeof st.error === 'string' ? st.error : st.error?.message) ||
        `sd-server 작업 상태: ${st.status}`;
      throw new Error(`sd-server 생성 실패: ${msg}`);
    }
  }

  throw new Error('sd-server 이미지 생성 시간이 초과되었습니다.');
}

async function generateViaSdServer({
  prompt,
  negativePrompt,
  width,
  height,
  steps,
  cfgScale,
  seed,
  sampler,
  sigmas,
  flowShift,
  referenceImageBuffer,
  strength,
  settings,
  onProgress,
}) {
  // Free any VRAM still held by Ollama before GPU diffusion runs on 8GB cards
  await unloadOllamaModels(settings.ollamaUrl);
  const base = await resolveSdServerBase(settings);

  // Prefer native async /sdcpp/v1/img_gen for real step-by-step progress (Step 1/N -> VAE -> PNG)
  const nativeBuf = await generateViaSdServerNativeAsync({
    base,
    prompt,
    negativePrompt,
    width,
    height,
    steps,
    cfgScale,
    seed,
    sampler,
    sigmas,
    flowShift,
    referenceImageBuffer,
    strength,
    onProgress,
  });
  if (nativeBuf) return nativeBuf;

  // Fallback for older sd-server builds without /sdcpp/v1/img_gen
  const extraArgs = {
    seed: Number(seed),
    sample_steps: Number(steps),
    cfg_scale: Number(cfgScale),
    sampling_method: sampler || 'euler',
  };
  if (negativePrompt && negativePrompt.trim()) {
    extraArgs.negative_prompt = negativePrompt.trim();
  }
  if (sigmas) {
    extraArgs.sigmas = sigmas;
  }
  if (flowShift !== null && flowShift !== undefined && flowShift !== '') {
    extraArgs.flow_shift = Number(flowShift);
  }

  const annotatedPrompt = `${prompt} <sd_cpp_extra_args>${JSON.stringify(extraArgs)}</sd_cpp_extra_args>`;
  const res = await fetch(`${base}/v1/images/generations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: annotatedPrompt,
      size: `${width}x${height}`,
      n: 1,
      response_format: 'b64_json',
      output_format: 'png',
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`sd-server 이미지 생성 오류 (${res.status}): ${errText.slice(0, 300)}`);
  }

  const json = await res.json();
  const item = json?.data?.[0];
  if (item?.b64_json) {
    return Buffer.from(item.b64_json, 'base64');
  }
  if (item?.url) {
    const dl = await fetch(item.url);
    if (!dl.ok) throw new Error(`생성 이미지 다운로드 실패 (${dl.status})`);
    return Buffer.from(await dl.arrayBuffer());
  }
  throw new Error('sd-server 응답에서 이미지 데이터를 찾지 못했습니다.');
}

async function generateViaOpenAICompatible({ prompt, width, height, settings }) {
  const headers = { 'Content-Type': 'application/json' };
  if (settings.openaiApiKey) {
    headers.Authorization = `Bearer ${settings.openaiApiKey}`;
  }
  const res = await fetch(settings.openaiEndpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: settings.openaiModel || 'qwen-image-2.1-uncensored',
      prompt,
      n: 1,
      size: `${width}x${height}`,
      response_format: 'b64_json',
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`OpenAI 호환 이미지 API 오류 (${res.status}): ${errText.slice(0, 300)}`);
  }
  const json = await res.json();
  const item = json?.data?.[0];
  if (item?.b64_json) return Buffer.from(item.b64_json, 'base64');
  if (item?.url) {
    const dl = await fetch(item.url);
    if (!dl.ok) throw new Error(`이미지 URL 다운로드 실패 (${dl.status})`);
    return Buffer.from(await dl.arrayBuffer());
  }
  throw new Error('API 응답에 b64_json 또는 url 필드가 없습니다.');
}

async function generateViaComfyUI({
  prompt,
  negativePrompt,
  width,
  height,
  steps,
  cfgScale,
  seed,
  sampler,
  settings,
  preset,
}) {
  const base = (settings.comfyuiUrl || 'http://host.docker.internal:8188').replace(/\/+$/, '');
  const unetFile = path.basename(
    settings.customModelPaths?.diffusion ||
      preset.files.find((f) => f.role === 'diffusion')?.relativePath ||
      'qwen-image-2.1-UC-Q4_K_M.gguf',
  );
  const clipFile = path.basename(
    settings.customModelPaths?.llm ||
      preset.files.find((f) => f.role === 'llm')?.relativePath ||
      'qwen3vl_8b_int8_convrot.safetensors',
  );
  const vaeFile = path.basename(
    settings.customModelPaths?.vae ||
      preset.files.find((f) => f.role === 'vae')?.relativePath ||
      'qwen_image_2.1_vae_bf16.safetensors',
  );

  const workflow = {
    '1': { class_type: 'UnetLoaderGGUF', inputs: { unet_name: unetFile } },
    '2': { class_type: 'CLIPLoader', inputs: { clip_name: clipFile, type: 'qwen_image' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: vaeFile } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: prompt, clip: ['2', 0] } },
    '5': { class_type: 'CLIPTextEncode', inputs: { text: negativePrompt || '', clip: ['2', 0] } },
    '6': { class_type: 'EmptySD3LatentImage', inputs: { width: Number(width), height: Number(height), batch_size: 1 } },
    '7': {
      class_type: 'KSampler',
      inputs: {
        seed: Number(seed),
        steps: Number(steps),
        cfg: Number(cfgScale),
        sampler_name: sampler || 'euler',
        scheduler: 'simple',
        denoise: 1.0,
        model: ['1', 0],
        positive: ['4', 0],
        negative: ['5', 0],
        latent_image: ['6', 0],
      },
    },
    '8': { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } },
    '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'qwen_studio', images: ['8', 0] } },
  };

  const submitRes = await fetch(`${base}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prompt: workflow }),
  });
  if (!submitRes.ok) {
    const txt = await submitRes.text().catch(() => '');
    throw new Error(`ComfyUI 워크플로우 제출 오류 (${submitRes.status}): ${txt.slice(0, 240)}`);
  }
  const { prompt_id: promptId } = await submitRes.json();

  for (let attempt = 0; attempt < 300; attempt += 1) {
    await new Promise((r) => setTimeout(r, 1500));
    const histRes = await fetch(`${base}/history/${promptId}`);
    if (!histRes.ok) continue;
    const hist = await histRes.json();
    const record = hist?.[promptId];
    const images = record?.outputs?.['9']?.images;
    if (Array.isArray(images) && images.length > 0) {
      const img = images[0];
      const viewUrl = `${base}/view?filename=${encodeURIComponent(img.filename)}&subfolder=${encodeURIComponent(img.subfolder || '')}&type=${encodeURIComponent(img.type || 'output')}`;
      const imgRes = await fetch(viewUrl);
      if (!imgRes.ok) throw new Error(`ComfyUI 출력 이미지 다운로드 실패 (${imgRes.status})`);
      return Buffer.from(await imgRes.arrayBuffer());
    }
  }
  throw new Error('ComfyUI 이미지 생성 시간이 초과되었습니다.');
}

export async function generateImageBuffer({
  prompt,
  negativePrompt = '',
  width = 1024,
  height = 1024,
  steps,
  cfgScale,
  seed,
  sampler,
  referenceImageBuffer = null,
  strength = 0.65,
  settings,
  previewMode = false,
  sceneIndex = 0,
  onProgress = null,
}) {
  const preset = MODEL_PRESETS[settings.activePreset] || MODEL_PRESETS['turbo-uncensored'];
  const resolvedSteps = Number(steps || preset.defaults.steps);
  const resolvedCfg = cfgScale !== undefined && cfgScale !== '' ? Number(cfgScale) : preset.defaults.cfgScale;
  const resolvedSampler = sampler || preset.defaults.sampler;
  const resolvedSeed =
    seed !== undefined && seed !== '' && Number(seed) >= 0
      ? Number(seed)
      : Math.floor(Math.random() * 2147483647);

  if (previewMode) {
    ensureDirectories();
    const tmpFile = path.join(TMP_DIR, `preview_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.png`);
    try {
      await generateTestImageFrame({
        outputPath: tmpFile,
        width,
        height,
        seed: resolvedSeed,
        sceneIndex,
      });
      return {
        buffer: fs.readFileSync(tmpFile),
        seed: resolvedSeed,
        steps: resolvedSteps,
        cfgScale: resolvedCfg,
        provider: 'pipeline-preview',
      };
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  }

  let buffer;
  if (settings.provider === 'openai-compatible') {
    buffer = await generateViaOpenAICompatible({ prompt, width, height, settings });
  } else if (settings.provider === 'comfyui') {
    buffer = await generateViaComfyUI({
      prompt,
      negativePrompt,
      width,
      height,
      steps: resolvedSteps,
      cfgScale: resolvedCfg,
      seed: resolvedSeed,
      sampler: resolvedSampler,
      settings,
      preset,
    });
  } else {
    buffer = await generateViaSdServer({
      prompt,
      negativePrompt,
      width,
      height,
      steps: resolvedSteps,
      cfgScale: resolvedCfg,
      seed: resolvedSeed,
      sampler: resolvedSampler,
      sigmas: preset.defaults.sigmas,
      flowShift: preset.defaults.flowShift,
      referenceImageBuffer,
      strength,
      settings,
      onProgress,
    });
  }

  return {
    buffer,
    seed: resolvedSeed,
    steps: resolvedSteps,
    cfgScale: resolvedCfg,
    provider: settings.provider,
  };
}
