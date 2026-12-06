import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import express from 'express';
import multer from 'multer';
import { v4 as uuidv4 } from 'uuid';

import {
  PORT,
  OUTPUTS_DIR,
  THUMBS_DIR,
  UPLOADS_DIR,
  TMP_DIR,
  MODEL_PRESETS,
  ensureDirectories,
  loadSettings,
  saveSettings,
  writeActivePresetEnv,
} from './config.js';
import { listMedia, getMediaById, addMedia, updateMedia, deleteMedia } from './store.js';
import { checkOllama, enhancePrompt, generateStoryboard, optimizeForQwenImage } from './services/ollama.js';
import { checkInferenceStatus, generateImageBuffer } from './services/inference.js';
import {
  animateSingleImage,
  composeStoryboardVideo,
  callExternalVideoApi,
  extractVideoThumbnail,
  probeMedia,
} from './services/video.js';
import {
  downloadEvents,
  getModelsStatus,
  downloadModelFile,
  downloadPresetRequired,
  cancelDownload,
} from './services/downloader.js';

ensureDirectories();
writeActivePresetEnv(loadSettings());

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
app.use(express.json({ limit: '25mb' }));

// Global security headers & scanner path blocking (direct Ingress route doesn't pass through jig-portal)
const SCANNER_PATH_RE = /^\/(?:\.env|\.git|\.svn|wp-admin|wp-login|wp-content|xmlrpc\.php|phpmyadmin|phpinfo|cgi-bin\/|actuator\b)|(?:\.php|\.asp|\.aspx|\.jsp)$/i;
app.use((req, res, next) => {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=()');
  const cfVisitor = String(req.headers['cf-visitor'] || '');
  if (req.secure || req.headers['x-forwarded-proto'] === 'https' || cfVisitor.includes('"https"')) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const cleanP = String(req.path || '/').replace(/^\/make-image/i, '') || '/';
  if (SCANNER_PATH_RE.test(cleanP)) {
    return res.status(403).type('text/plain; charset=utf-8').send('Forbidden');
  }
  next();
});

function isExternalRequest(req) {
  if (req.headers['cf-ray'] || req.headers['cf-connecting-ip']) return true;
  const ip = String(req.ip || req.socket?.remoteAddress || '');
  if (
    ip === '127.0.0.1' ||
    ip === '::1' ||
    ip.startsWith('::ffff:127.') ||
    ip.startsWith('10.') ||
    ip.startsWith('::ffff:10.') ||
    ip.startsWith('172.') ||
    ip.startsWith('::ffff:172.')
  ) {
    return false;
  }
  return true;
}

function requireInternalAdmin(req, res, next) {
  if (isExternalRequest(req)) {
    return res.status(403).json({
      ok: false,
      error: '보안상 서버 설정 변경 및 모델 다운로드는 내부 관리자 콘솔(/admin)에서만 허용됩니다.',
    });
  }
  next();
}

function sanitizeSettingsForClient(settings, external = true) {
  const masked = {
    ...settings,
    hfToken: settings.hfToken ? '••••••••' : '',
    openaiApiKey: settings.openaiApiKey ? '••••••••' : '',
  };
  if (external) {
    masked.sdServerUrl = 'Internal GPU Bridge';
    masked.sdFallbackUrl = 'Internal GPU Bridge';
    masked.ollamaUrl = 'Internal Ollama Bridge';
    masked.comfyuiUrl = 'Internal Bridge';
    masked.openaiEndpoint = 'Internal Bridge';
    masked.externalVideoApiUrl = settings.externalVideoApiUrl ? 'Configured (Hidden)' : '';
  }
  return masked;
}

const SAFE_UPLOAD_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.webm', '.mov']);
const SAFE_MEDIA_MIME = new Map([
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.webp', 'image/webp'],
  ['.gif', 'image/gif'],
  ['.mp4', 'video/mp4'],
  ['.webm', 'video/webm'],
  ['.mov', 'video/quicktime'],
]);

function safeMediaContentType(filename, fallbackType = 'image') {
  const ext = path.extname(String(filename || '')).toLowerCase();
  return SAFE_MEDIA_MIME.get(ext) || (fallbackType === 'video' ? 'video/mp4' : 'image/png');
}

// GPU generation abuse protection (max 3 concurrent running jobs globally)
function countRunningJobs() {
  let n = 0;
  for (const j of jobs.values()) {
    if (j.status === 'running') n += 1;
  }
  return n;
}

// Support serving under both "/" (localhost:8787) and "/make-image/" (Cloudflare Tunnel)
const MOUNT_PREFIX = '/make-image';
app.use((req, res, next) => {
  if (req.path === MOUNT_PREFIX) {
    const qIdx = req.url.indexOf('?');
    const qs = qIdx >= 0 ? req.url.slice(qIdx) : '';
    return res.redirect(301, `${MOUNT_PREFIX}/${qs}`);
  }
  if (req.url.startsWith(`${MOUNT_PREFIX}/`) || req.url.startsWith(`${MOUNT_PREFIX}?`)) {
    req.url = req.url.slice(MOUNT_PREFIX.length) || '/';
  }
  next();
});

const upload = multer({
  dest: UPLOADS_DIR,
  limits: { fileSize: 50 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    const okMime = /^(image\/(png|jpe?g|webp|gif)|video\/(mp4|webm|quicktime))$/.test(mime);
    if (SAFE_UPLOAD_EXT.has(ext) && okMime) cb(null, true);
    else cb(new Error('허용된 이미지/영상 형식(PNG, JPG, WebP, GIF, MP4, WebM, MOV)만 업로드할 수 있습니다.'));
  },
});

// In-memory active job tracker + SSE broadcaster
const jobEvents = new EventEmitter();
jobEvents.setMaxListeners(50);
const jobs = new Map();

function createJob(type, title) {
  const job = {
    id: uuidv4(),
    type,
    title,
    status: 'running', // 'running' | 'done' | 'error'
    stage: '준비 중...',
    progress: 5,
    resultId: null,
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  jobEvents.emit('job', job);
  return job;
}

function updateJob(id, patch) {
  const existing = jobs.get(id);
  if (!existing) return null;
  const next = { ...existing, ...patch, updatedAt: new Date().toISOString() };
  jobs.set(id, next);
  jobEvents.emit('job', next);
  return next;
}

function listRecentJobs() {
  return Array.from(jobs.values())
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 20);
}

// Static frontend files
app.use(express.static(path.resolve('./public')));

// Health & System Status
app.get('/api/status', async (req, res) => {
  const settings = loadSettings();
  const [ollama, inference] = await Promise.all([
    checkOllama(settings.ollamaUrl),
    checkInferenceStatus(settings),
  ]);
  const models = getModelsStatus(settings);
  res.json({
    ok: true,
    isAdmin: !isExternalRequest(req),
    ollama,
    inference,
    modelsSummary: {
      activePreset: settings.activePreset,
      requiredReady: Boolean(models.presets.find((p) => p.id === settings.activePreset)?.requiredReady),
      anyDownloading: models.anyDownloading,
    },
    settings: sanitizeSettingsForClient(settings, isExternalRequest(req)),
  });
});

// Settings (secrets & internal URLs masked; writes restricted to internal /admin to prevent SSRF)
app.get('/api/settings', (req, res) => {
  const settings = loadSettings();
  res.json({
    settings: sanitizeSettingsForClient(settings, isExternalRequest(req)),
    presets: Object.values(MODEL_PRESETS),
  });
});

app.put('/api/settings', requireInternalAdmin, (req, res) => {
  try {
    const incoming = { ...(req.body || {}) };
    if (incoming.hfToken === '••••••••') delete incoming.hfToken;
    if (incoming.openaiApiKey === '••••••••') delete incoming.openaiApiKey;
    const saved = saveSettings(incoming);
    res.json({ ok: true, settings: sanitizeSettingsForClient(saved, false) });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// SSE Event Stream (jobs + downloads)
app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  send('init', { jobs: listRecentJobs(), models: getModelsStatus() });

  const onJob = (job) => send('job', job);
  const onDl = (dl) => send('download', dl);
  jobEvents.on('job', onJob);
  downloadEvents.on('progress', onDl);

  const ping = setInterval(() => {
    res.write(': ping\n\n');
  }, 20000);

  req.on('close', () => {
    clearInterval(ping);
    jobEvents.off('job', onJob);
    downloadEvents.off('progress', onDl);
  });
});

// Models Manager & Downloader
app.get('/api/models', (_req, res) => {
  res.json(getModelsStatus());
});

app.post('/api/models/download', requireInternalAdmin, async (req, res) => {
  try {
    const { presetId, role, includeVision = false } = req.body || {};
    const targetPreset = presetId || loadSettings().activePreset;
    if (role) {
      const result = await downloadModelFile({ presetId: targetPreset, role });
      res.json({ ok: true, result });
    } else {
      const results = await downloadPresetRequired({ presetId: targetPreset, includeVision });
      res.json({ ok: true, results });
    }
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/models/cancel', requireInternalAdmin, (req, res) => {
  const { relativePath } = req.body || {};
  const cancelled = cancelDownload(relativePath);
  res.json({ ok: true, cancelled });
});

// Ollama Prompt Enhancer & Storyboard Generator
app.post('/api/prompt/enhance', async (req, res) => {
  try {
    const { prompt, style = 'cinematic', mode = 'image', model } = req.body || {};
    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ ok: false, error: '프롬프트를 입력해 주세요.' });
    }
    const settings = loadSettings();
    const enhanced = await enhancePrompt({
      ollamaUrl: settings.ollamaUrl,
      model: model || settings.ollamaModel,
      prompt: prompt.trim(),
      style,
      mode,
    });
    res.json({ ok: true, enhanced });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/prompt/storyboard', async (req, res) => {
  try {
    const { prompt, sceneCount = 4, style = 'cinematic', model } = req.body || {};
    if (!prompt || !prompt.trim()) {
      return res.status(400).json({ ok: false, error: '영상 콘셉트 프롬프트를 입력해 주세요.' });
    }
    const settings = loadSettings();
    const result = await generateStoryboard({
      ollamaUrl: settings.ollamaUrl,
      model: model || settings.ollamaModel,
      prompt: prompt.trim(),
      sceneCount,
      style,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Dedicated Qwen-Image-2.1-Uncensored Korean Prompt Optimizer
app.post('/api/prompt/optimize', async (req, res) => {
  try {
    const body = req.body || {};
    const koreanPrompt = String(body.prompt || '').trim();
    if (!koreanPrompt) {
      return res.status(400).json({ ok: false, error: '최적화할 한글 프롬프트를 입력해 주세요.' });
    }
    const settings = loadSettings();
    const result = await optimizeForQwenImage({
      ollamaUrl: settings.ollamaUrl,
      model: body.model || settings.ollamaModel,
      koreanPrompt,
      fidelityMode: String(body.fidelityMode || 'vivid'),
      shot: String(body.shot || 'auto'),
      lighting: String(body.lighting || 'auto'),
      keepUnfiltered: body.keepUnfiltered !== false,
      antiCensorNegative: body.antiCensorNegative !== false,
      naturalRealism: body.naturalRealism !== false,
      preserveTypography: Boolean(body.preserveTypography),
      bypassOllama: Boolean(body.bypassOllama),
      activePreset: settings.activePreset,
    });
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Generate Image (async job with SSE updates)
app.post('/api/generate/image', upload.single('referenceImage'), async (req, res) => {
  try {
    if (countRunningJobs() >= 3) {
      if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
      return res.status(429).json({ ok: false, error: '현재 GPU 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.' });
    }
    const body = req.body || {};
    const prompt = String(body.prompt || '').trim();
    if (!prompt) {
      if (req.file) fs.unlinkSync(req.file.path);
      return res.status(400).json({ ok: false, error: '프롬프트를 입력해 주세요.' });
    }

    const settings = loadSettings();
    const width = Math.max(256, Math.min(2048, Number(body.width) || 1024));
    const height = Math.max(256, Math.min(2048, Number(body.height) || 1024));
    const negativePrompt = String(body.negativePrompt || '').trim();
    const autoEnhance = body.autoEnhance === true || body.autoEnhance === 'true';
    const previewMode = body.previewMode === true || body.previewMode === 'true';
    const style = String(body.style || 'cinematic');
    const steps = body.steps ? Number(body.steps) : undefined;
    const cfgScale = body.cfgScale !== undefined && body.cfgScale !== '' ? Number(body.cfgScale) : undefined;
    const seed = body.seed !== undefined && body.seed !== '' ? Number(body.seed) : undefined;
    const strength = body.strength ? Number(body.strength) : 0.65;
    const refMediaId = body.referenceMediaId ? String(body.referenceMediaId) : null;

    let referenceBuffer = null;
    if (req.file) {
      referenceBuffer = fs.readFileSync(req.file.path);
      fs.unlinkSync(req.file.path);
    } else if (refMediaId) {
      const existingMedia = getMediaById(refMediaId);
      if (existingMedia && existingMedia.type === 'image') {
        const refPath = path.join(OUTPUTS_DIR, path.basename(existingMedia.filename));
        if (fs.existsSync(refPath)) referenceBuffer = fs.readFileSync(refPath);
      }
    }

    const job = createJob('image', prompt.slice(0, 48));
    res.json({ ok: true, job });

    // Background execution
    (async () => {
      try {
        let finalPrompt = prompt;
        if (autoEnhance) {
          updateJob(job.id, { stage: 'Ollama 프롬프트 고도화 중...', progress: 10 });
          try {
            finalPrompt = await enhancePrompt({
              ollamaUrl: settings.ollamaUrl,
              model: settings.ollamaModel,
              prompt,
              style,
              mode: 'image',
            });
          } catch (err) {
            console.warn('[generate/image] Enhance skipped:', err.message);
          }
        }

        const basePct = autoEnhance ? 16 : 8;
        updateJob(job.id, {
          stage: previewMode
            ? '파이프라인 테스트 프레임 렌더링 중...'
            : 'qwen-image-2.1-uncensored 생성 준비 중...',
          progress: basePct,
        });

        const result = await generateImageBuffer({
          prompt: finalPrompt,
          negativePrompt,
          width,
          height,
          steps,
          cfgScale,
          seed,
          referenceImageBuffer: referenceBuffer,
          strength,
          settings,
          previewMode,
          onProgress: ({ fraction, stage }) => {
            const pct = Math.min(95, Math.max(basePct, Math.round(basePct + fraction * (95 - basePct))));
            updateJob(job.id, { stage, progress: pct });
          },
        });

        updateJob(job.id, { stage: '이미지 저장 및 메타데이터 기록 중...', progress: 97 });

        const id = uuidv4();
        const filename = `qwen-img-${Date.now()}-${id.slice(0, 6)}.png`;
        const fullPath = path.join(OUTPUTS_DIR, filename);
        fs.writeFileSync(fullPath, result.buffer);

        const stat = fs.statSync(fullPath);
        const media = addMedia({
          id,
          type: 'image',
          title: prompt.slice(0, 60),
          filename,
          thumbnailFilename: null,
          mimeType: 'image/png',
          sizeBytes: stat.size,
          width,
          height,
          prompt,
          enhancedPrompt: finalPrompt !== prompt ? finalPrompt : null,
          negativePrompt: negativePrompt || null,
          seed: result.seed,
          steps: result.steps,
          cfgScale: result.cfgScale,
          preset: settings.activePreset,
          provider: result.provider,
          favorite: false,
          createdAt: new Date().toISOString(),
        });

        updateJob(job.id, {
          status: 'done',
          stage: '이미지 생성 완료',
          progress: 100,
          resultId: media.id,
        });
      } catch (err) {
        updateJob(job.id, {
          status: 'error',
          stage: '생성 실패',
          error: err.message,
        });
      }
    })();
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Generate Video (Single-Image Animation / Storyboard Multi-Keyframe / Gallery Stitch / External I2V)
app.post('/api/generate/video', async (req, res) => {
  try {
    if (countRunningJobs() >= 3) {
      return res.status(429).json({ ok: false, error: '현재 영상/GPU 작업이 진행 중입니다. 잠시 후 다시 시도해 주세요.' });
    }
    const body = req.body || {};
    const mode = String(body.mode || 'storyboard'); // 'storyboard' | 'animate' | 'stitch' | 'external-i2v'
    const prompt = String(body.prompt || '').trim();
    const width = Math.max(384, Math.min(1920, Number(body.width) || 1024));
    const height = Math.max(384, Math.min(1080, Number(body.height) || 576));
    const fps = Math.max(12, Math.min(60, Number(body.fps) || 24));
    const clipDurationSec = Number(body.clipDurationSec || body.durationSec || 3.5);
    const transitionDurationSec = Number(body.transitionDurationSec || 0.7);
    const transitionType = String(body.transitionType || 'dissolve');
    const motionEffect = String(body.motionEffect || 'ken-burns');
    const colorGrade = String(body.colorGrade || 'cinematic');
    const previewMode = Boolean(body.previewMode);
    const chainReference = Boolean(body.chainReference);
    const seed = body.seed !== undefined && body.seed !== '' ? Number(body.seed) : Math.floor(Math.random() * 2147483647);
    const settings = loadSettings();

    if (mode === 'animate' && !body.sourceMediaId) {
      return res.status(400).json({ ok: false, error: '애니메이션할 원본 이미지를 선택해 주세요.' });
    }
    if (mode === 'stitch' && (!Array.isArray(body.mediaIds) || body.mediaIds.length < 2)) {
      return res.status(400).json({ ok: false, error: '영상으로 합칠 이미지를 2장 이상 선택해 주세요.' });
    }
    if (mode === 'storyboard' && !prompt && (!Array.isArray(body.scenes) || body.scenes.length === 0)) {
      return res.status(400).json({ ok: false, error: '영상 프롬프트 또는 스토리보드 장면을 입력해 주세요.' });
    }

    const title = prompt ? prompt.slice(0, 48) : mode === 'animate' ? '이미지 모션 영상' : '갤러리 시퀀스 영상';
    const job = createJob('video', title);
    res.json({ ok: true, job });

    (async () => {
      const tempFiles = [];
      try {
        const id = uuidv4();
        const filename = `qwen-vid-${Date.now()}-${id.slice(0, 6)}.mp4`;
        const thumbFilename = `thumb-${id.slice(0, 8)}.jpg`;
        const outputPath = path.join(OUTPUTS_DIR, filename);
        const thumbPath = path.join(THUMBS_DIR, thumbFilename);

        let meta = { width, height, durationSec: clipDurationSec, fps };
        let recordedScenes = null;
        let sourceMediaId = body.sourceMediaId || null;
        let usedProvider = previewMode ? 'pipeline-preview+ffmpeg' : `${settings.provider}+ffmpeg`;

        if (mode === 'external-i2v') {
          const src = getMediaById(body.sourceMediaId);
          if (!src || src.type !== 'image') {
            throw new Error('원본 이미지를 찾을 수 없습니다.');
          }
          const imgPath = path.join(OUTPUTS_DIR, path.basename(src.filename));
          updateJob(job.id, { stage: '외부 I2V 영상 서버 요청 중...', progress: 35 });
          const vidBuf = await callExternalVideoApi({
            imageBuffer: fs.readFileSync(imgPath),
            prompt: prompt || src.prompt || '',
            durationSec: clipDurationSec,
            fps,
            externalVideoApiUrl: settings.externalVideoApiUrl,
          });
          fs.writeFileSync(outputPath, vidBuf);
          await extractVideoThumbnail(outputPath, thumbPath);
          const probed = await probeMedia(outputPath);
          const dur = Number(probed?.format?.duration || clipDurationSec);
          meta = { width, height, durationSec: Number(dur.toFixed(2)), fps };
          usedProvider = 'external-i2v';
        } else if (mode === 'animate') {
          const src = getMediaById(body.sourceMediaId);
          if (!src || src.type !== 'image') {
            throw new Error('선택한 원본 이미지를 찾을 수 없습니다.');
          }
          const imgPath = path.join(OUTPUTS_DIR, path.basename(src.filename));
          updateJob(job.id, { stage: `FFmpeg 시네마틱 모션(${motionEffect}) 렌더링 중...`, progress: 45 });
          meta = await animateSingleImage({
            imagePath: imgPath,
            outputPath,
            thumbPath,
            width,
            height,
            durationSec: clipDurationSec,
            fps,
            motionEffect,
            colorGrade,
          });
          usedProvider = 'ffmpeg-motion';
        } else if (mode === 'stitch') {
          const frames = [];
          const motions = ['zoom-in', 'pan-right', 'ken-burns', 'zoom-out', 'pan-left', 'breathe'];
          for (let i = 0; i < body.mediaIds.length; i += 1) {
            const m = getMediaById(body.mediaIds[i]);
            if (!m || m.type !== 'image') continue;
            const fp = path.join(OUTPUTS_DIR, path.basename(m.filename));
            if (fs.existsSync(fp)) {
              frames.push({ imagePath: fp, motion: motions[i % motions.length] });
            }
          }
          if (frames.length < 2) {
            throw new Error('유효한 이미지 파일을 2개 이상 찾지 못했습니다.');
          }
          updateJob(job.id, { stage: `선택한 이미지 ${frames.length}장으로 영상 합성 중...`, progress: 35 });
          meta = await composeStoryboardVideo({
            frames,
            outputPath,
            thumbPath,
            width,
            height,
            clipDurationSec,
            transitionDurationSec,
            transitionType,
            fps,
            colorGrade,
            onStage: (stage) => updateJob(job.id, { stage, progress: 70 }),
          });
          usedProvider = 'ffmpeg-stitch';
        } else {
          // Storyboard multi-keyframe video using qwen-image-2.1-uncensored
          let scenes = Array.isArray(body.scenes) && body.scenes.length > 0 ? body.scenes : null;
          if (!scenes) {
            updateJob(job.id, { stage: 'Ollama로 스토리보드 장면 분할 중...', progress: 12 });
            const sb = await generateStoryboard({
              ollamaUrl: settings.ollamaUrl,
              model: settings.ollamaModel,
              prompt,
              sceneCount: Number(body.sceneCount || 4),
              style: String(body.style || 'cinematic'),
            });
            scenes = sb.scenes;
          }
          recordedScenes = scenes;

          const frames = [];
          let prevBuffer = null;
          for (let i = 0; i < scenes.length; i += 1) {
            const scene = scenes[i];
            const sliceStart = 14 + (i / scenes.length) * 64;
            const sliceSpan = 64 / scenes.length;
            updateJob(job.id, {
              stage: previewMode
                ? `테스트 키프레임 생성 (${i + 1}/${scenes.length})...`
                : `[키프레임 ${i + 1}/${scenes.length}] 생성 준비 중...`,
              progress: Math.round(sliceStart),
            });

            const imgRes = await generateImageBuffer({
              prompt: scene.prompt || prompt,
              negativePrompt: String(body.negativePrompt || ''),
              width,
              height,
              steps: body.steps ? Number(body.steps) : undefined,
              cfgScale: body.cfgScale !== undefined && body.cfgScale !== '' ? Number(body.cfgScale) : undefined,
              seed: seed + i,
              referenceImageBuffer: chainReference && prevBuffer ? prevBuffer : null,
              strength: 0.72,
              settings,
              previewMode,
              sceneIndex: i,
              onProgress: ({ fraction, stage }) => {
                const pct = Math.min(78, Math.round(sliceStart + fraction * sliceSpan));
                updateJob(job.id, {
                  stage: `[키프레임 ${i + 1}/${scenes.length}] ${stage}`,
                  progress: pct,
                });
              },
            });

            prevBuffer = imgRes.buffer;
            const framePath = path.join(TMP_DIR, `kf_${id.slice(0, 6)}_${i}.png`);
            fs.writeFileSync(framePath, imgRes.buffer);
            tempFiles.push(framePath);

            // Also optionally save keyframes to gallery if requested
            if (body.saveKeyframes) {
              const kfId = uuidv4();
              const kfFilename = `qwen-kf-${Date.now()}-${i + 1}-${kfId.slice(0, 5)}.png`;
              fs.copyFileSync(framePath, path.join(OUTPUTS_DIR, kfFilename));
              addMedia({
                id: kfId,
                type: 'image',
                title: `[키프레임 ${i + 1}] ${scene.caption || prompt.slice(0, 40)}`,
                filename: kfFilename,
                thumbnailFilename: null,
                mimeType: 'image/png',
                sizeBytes: imgRes.buffer.length,
                width,
                height,
                prompt: scene.prompt || prompt,
                seed: imgRes.seed,
                steps: imgRes.steps,
                cfgScale: imgRes.cfgScale,
                preset: settings.activePreset,
                provider: imgRes.provider,
                favorite: false,
                createdAt: new Date().toISOString(),
              });
            }

            frames.push({
              imagePath: framePath,
              motion: scene.motion || motionEffect,
            });
          }

          meta = await composeStoryboardVideo({
            frames,
            outputPath,
            thumbPath,
            width,
            height,
            clipDurationSec,
            transitionDurationSec,
            transitionType,
            fps,
            colorGrade,
            onStage: (stage) => updateJob(job.id, { stage, progress: 84 }),
          });
        }

        const stat = fs.statSync(outputPath);
        const media = addMedia({
          id,
          type: 'video',
          title,
          filename,
          thumbnailFilename: fs.existsSync(thumbPath) ? thumbFilename : null,
          mimeType: 'video/mp4',
          sizeBytes: stat.size,
          width: meta.width,
          height: meta.height,
          durationSec: meta.durationSec,
          fps: meta.fps,
          prompt: prompt || title,
          motionEffect,
          transitionType,
          colorGrade,
          scenes: recordedScenes,
          sourceMediaId,
          seed,
          preset: settings.activePreset,
          provider: usedProvider,
          favorite: false,
          createdAt: new Date().toISOString(),
        });

        updateJob(job.id, {
          status: 'done',
          stage: '영상 생성 완료',
          progress: 100,
          resultId: media.id,
        });
      } catch (err) {
        updateJob(job.id, {
          status: 'error',
          stage: '영상 생성 실패',
          error: err.message,
        });
      } finally {
        for (const tf of tempFiles) {
          if (fs.existsSync(tf)) fs.unlinkSync(tf);
        }
      }
    })();
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Upload local image directly into gallery (for animating or stitching!)
app.post('/api/media/upload', upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: '업로드할 파일을 선택해 주세요.' });
    const ext = path.extname(req.file.originalname || '.png').toLowerCase() || '.png';
    const isVideo = ['.mp4', '.webm', '.mov'].includes(ext);
    const id = uuidv4();
    const filename = `upload-${Date.now()}-${id.slice(0, 6)}${ext}`;
    const destPath = path.join(OUTPUTS_DIR, filename);
    fs.renameSync(req.file.path, destPath);

    let thumbFilename = null;
    let width = 1024;
    let height = 1024;
    let durationSec = null;
    const probed = await probeMedia(destPath);
    const vStream = probed?.streams?.find((s) => s.codec_type === 'video');
    if (vStream) {
      width = Number(vStream.width) || width;
      height = Number(vStream.height) || height;
    }
    if (isVideo) {
      durationSec = Number(probed?.format?.duration || 0) || null;
      thumbFilename = `thumb-${id.slice(0, 8)}.jpg`;
      try {
        await extractVideoThumbnail(destPath, path.join(THUMBS_DIR, thumbFilename));
      } catch {
        thumbFilename = null;
      }
    }

    const stat = fs.statSync(destPath);
    const media = addMedia({
      id,
      type: isVideo ? 'video' : 'image',
      title: req.file.originalname || '업로드 미디어',
      filename,
      thumbnailFilename: thumbFilename,
      mimeType: req.file.mimetype || (isVideo ? 'video/mp4' : 'image/png'),
      sizeBytes: stat.size,
      width,
      height,
      durationSec,
      prompt: `로컬 업로드: ${req.file.originalname}`,
      provider: 'upload',
      favorite: false,
      createdAt: new Date().toISOString(),
    });

    res.json({ ok: true, media });
  } catch (err) {
    if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Media Gallery CRUD
app.get('/api/media', (req, res) => {
  const { type = 'all', favorite = 'false', search = '' } = req.query;
  const items = listMedia({
    type: String(type),
    favorite: favorite === 'true',
    search: String(search),
  });
  res.json({ ok: true, items });
});

app.get('/api/media/:id', (req, res) => {
  const item = getMediaById(req.params.id);
  if (!item) return res.status(404).json({ ok: false, error: '미디어를 찾을 수 없습니다.' });
  res.json({ ok: true, item });
});

app.patch('/api/media/:id/favorite', (req, res) => {
  const item = getMediaById(req.params.id);
  if (!item) return res.status(404).json({ ok: false, error: '미디어를 찾을 수 없습니다.' });
  const updated = updateMedia(item.id, { favorite: !item.favorite });
  res.json({ ok: true, item: updated });
});

app.delete('/api/media/:id', requireInternalAdmin, (req, res) => {
  const removed = deleteMedia(req.params.id);
  if (!removed) return res.status(404).json({ ok: false, error: '미디어를 찾을 수 없습니다.' });
  res.json({ ok: true, removed });
});

// Media Stream (HTTP 206 Range support for smooth HTML5 video seeking/playback)
app.get('/api/media/:id/stream', (req, res) => {
  const item = getMediaById(req.params.id);
  if (!item) return res.status(404).send('Not found');
  const filePath = path.join(OUTPUTS_DIR, path.basename(item.filename));
  if (!fs.existsSync(filePath)) return res.status(404).send('File missing');

  const stat = fs.statSync(filePath);
  const fileSize = stat.size;
  const range = req.headers.range;

  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', safeMediaContentType(item.filename, item.type));

  if (range) {
    const [startStr, endStr] = range.replace(/bytes=/, '').split('-');
    const start = parseInt(startStr, 10);
    const end = endStr ? parseInt(endStr, 10) : Math.min(start + 1024 * 1024 * 2, fileSize - 1);
    if (Number.isNaN(start) || start >= fileSize || end >= fileSize || start > end) {
      res.status(416).setHeader('Content-Range', `bytes */${fileSize}`);
      return res.end();
    }
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${fileSize}`);
    res.setHeader('Content-Length', end - start + 1);
    return fs.createReadStream(filePath, { start, end }).pipe(res);
  }

  res.setHeader('Content-Length', fileSize);
  return fs.createReadStream(filePath).pipe(res);
});

// Thumbnail endpoint
app.get('/api/media/:id/thumb', (req, res) => {
  const item = getMediaById(req.params.id);
  if (!item) return res.status(404).send('Not found');
  if (item.thumbnailFilename) {
    const tp = path.join(THUMBS_DIR, path.basename(item.thumbnailFilename));
    if (fs.existsSync(tp)) {
      res.setHeader('Content-Type', 'image/jpeg');
      return fs.createReadStream(tp).pipe(res);
    }
  }
  const fp = path.join(OUTPUTS_DIR, path.basename(item.filename));
  if (!fs.existsSync(fp)) return res.status(404).send('Not found');
  res.setHeader('Content-Type', safeMediaContentType(item.filename, item.type));
  return fs.createReadStream(fp).pipe(res);
});

// Force Attachment Download endpoint
app.get('/api/media/:id/download', (req, res) => {
  const item = getMediaById(req.params.id);
  if (!item) return res.status(404).json({ ok: false, error: '미디어를 찾을 수 없습니다.' });
  const filePath = path.join(OUTPUTS_DIR, path.basename(item.filename));
  if (!fs.existsSync(filePath)) return res.status(404).json({ ok: false, error: '파일이 존재하지 않습니다.' });
  res.download(filePath, item.filename);
});

app.get('/api/jobs', (_req, res) => {
  res.json({ ok: true, jobs: listRecentJobs() });
});

// Clean JSON error handler (prevents leaking stack traces on multer/fileFilter errors)
app.use((err, _req, res, _next) => {
  const status = err?.status || (err?.message?.includes('형식') ? 400 : 500);
  res.status(status).json({ ok: false, error: err?.message || '요청 처리 중 오류가 발생했습니다.' });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[qwen-image-studio] Server running on http://0.0.0.0:${PORT}`);
});
