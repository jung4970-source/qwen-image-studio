import fs from 'node:fs';
import path from 'node:path';

export const PORT = Number(process.env.PORT || 8787);
export const DATA_DIR = path.resolve(process.env.DATA_DIR || './data');
export const MODELS_DIR = path.resolve(process.env.MODELS_DIR || './models');
export const OUTPUTS_DIR = path.join(DATA_DIR, 'outputs');
export const THUMBS_DIR = path.join(DATA_DIR, 'thumbs');
export const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
export const TMP_DIR = path.join(DATA_DIR, 'tmp');
export const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
export const DB_FILE = path.join(DATA_DIR, 'db.json');

export function ensureDirectories() {
  for (const dir of [
    DATA_DIR,
    OUTPUTS_DIR,
    THUMBS_DIR,
    UPLOADS_DIR,
    TMP_DIR,
    MODELS_DIR,
    path.join(MODELS_DIR, 'diffusion_models'),
    path.join(MODELS_DIR, 'text_encoders'),
    path.join(MODELS_DIR, 'vae'),
  ]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export const MODEL_PRESETS = {
  'turbo-uncensored': {
    id: 'turbo-uncensored',
    name: 'Qwen-Image-2.1 Turbo Uncensored (RTX 4060 8GB 추천)',
    description:
      '8스텝 초고속 Turbo 디노이저(AD-Q4_K) + 거부 방향 제거(Abliterated) Qwen3-VL 텍스트 인코더(AD-Q4_K) + 공식 VAE. RTX 4060 8GB에서 가장 빠르고 안정적입니다.',
    recommendedVram: '8GB VRAM (--offload-to-cpu)',
    defaults: {
      steps: 8,
      cfgScale: 1.0,
      sampler: 'euler',
      sigmas: '1.0,0.978453,0.95418,0.926626,0.89508,0.845148,0.704534,0.414568,0.0',
      flowShift: null,
    },
    files: [
      {
        role: 'diffusion',
        label: 'Diffusion 모델 (Turbo AD-Q4_K)',
        relativePath: 'diffusion_models/Qwen-Image-2.1-Turbo-AD-Q4_K.gguf',
        url: 'https://huggingface.co/AtomicChat/Qwen-Image-2.1-Turbo-GGUF/resolve/main/Qwen-Image-2.1-Turbo-AD-Q4_K.gguf',
        sizeBytes: 4201694944,
        required: true,
      },
      {
        role: 'llm',
        label: 'Uncensored 텍스트 인코더 (Qwen3-VL-8B AD-Q4_K)',
        relativePath: 'text_encoders/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf',
        url: 'https://huggingface.co/AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF/resolve/main/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf',
        sizeBytes: 5287517120,
        required: true,
      },
      {
        role: 'vae',
        label: 'Qwen-Image-2.1 VAE (BF16)',
        relativePath: 'vae/qwen_image_2.1_vae_bf16.safetensors',
        url: 'https://huggingface.co/Comfy-Org/Qwen-Image-2.1/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors',
        sizeBytes: 675509688,
        required: true,
      },
      {
        role: 'vision',
        label: 'Vision Projector (이미지 편집·참조용, 선택)',
        relativePath: 'text_encoders/mmproj-Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf',
        url: 'https://huggingface.co/AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF/resolve/main/mmproj-Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf',
        sizeBytes: 1162568928,
        required: false,
      },
    ],
  },
  'standard-uncensored': {
    id: 'standard-uncensored',
    name: 'Qwen-Image-2.1 Standard Uncensored (Q4_K_M 고품질)',
    description:
      '풀 Qwen-Image-2.1 Uncensored 양자화 디노이저(Q4_K_M, 25스텝) + Abliterated Qwen3-VL 텍스트 인코더 + 공식 VAE. 디테일이 풍부하며 세밀한 묘사에 적합합니다.',
    recommendedVram: '8GB VRAM (--offload-to-cpu)',
    defaults: {
      steps: 25,
      cfgScale: 2.5,
      sampler: 'euler',
      sigmas: null,
      flowShift: 3,
    },
    files: [
      {
        role: 'diffusion',
        label: 'Diffusion 모델 (UC Q4_K_M)',
        relativePath: 'diffusion_models/qwen-image-2.1-UC-Q4_K_M.gguf',
        url: 'https://huggingface.co/hl091/Qwen-Image-2.1-Uncensored-Quantized/resolve/main/qwen-image-2.1-UC-Q4_K_M.gguf',
        sizeBytes: 4604558112,
        required: true,
      },
      {
        role: 'llm',
        label: 'Uncensored 텍스트 인코더 (Qwen3-VL-8B AD-Q4_K)',
        relativePath: 'text_encoders/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf',
        url: 'https://huggingface.co/AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF/resolve/main/Qwen-Image-2.1-Turbo-Uncensored-AD-Q4_K.gguf',
        sizeBytes: 5287517120,
        required: true,
      },
      {
        role: 'vae',
        label: 'Qwen-Image-2.1 VAE (BF16)',
        relativePath: 'vae/qwen_image_2.1_vae_bf16.safetensors',
        url: 'https://huggingface.co/hl091/Qwen-Image-2.1-Uncensored-Quantized/resolve/main/vae/qwen_image_2.1_vae_bf16.safetensors',
        sizeBytes: 675509688,
        required: true,
      },
      {
        role: 'vision',
        label: 'Vision Projector (이미지 편집·참조용, 선택)',
        relativePath: 'text_encoders/mmproj-Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf',
        url: 'https://huggingface.co/AtomicChat/Qwen-Image-2.1-Turbo-Uncensored-GGUF/resolve/main/mmproj-Qwen-Image-2.1-Turbo-Uncensored-BF16.gguf',
        sizeBytes: 1162568928,
        required: false,
      },
    ],
  },
};

export const DEFAULT_SETTINGS = {
  provider: 'sd-server', // 'sd-server' | 'openai-compatible' | 'comfyui'
  activePreset: 'turbo-uncensored',
  sdServerUrl: process.env.SD_SERVER_URL || 'http://sd-server:1234',
  sdFallbackUrl: process.env.SD_FALLBACK_URL || 'http://host.docker.internal:1234',
  openaiEndpoint: 'http://host.docker.internal:11434/v1/images/generations',
  openaiModel: 'qwen-image-2.1-uncensored',
  openaiApiKey: '',
  comfyuiUrl: process.env.COMFYUI_URL || 'http://host.docker.internal:8188',
  ollamaUrl: process.env.OLLAMA_URL || 'http://host.docker.internal:11434',
  ollamaModel: process.env.DEFAULT_OLLAMA_MODEL || 'qwen3:8b',
  externalVideoApiUrl: '',
  hfToken: process.env.HF_TOKEN || '',
  customModelPaths: {
    diffusion: '',
    llm: '',
    vae: '',
    vision: '',
  },
};

export function loadSettings() {
  ensureDirectories();
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      return {
        ...DEFAULT_SETTINGS,
        ...raw,
        customModelPaths: {
          ...DEFAULT_SETTINGS.customModelPaths,
          ...(raw.customModelPaths || {}),
        },
      };
    }
  } catch (err) {
    console.error('[config] Failed to load settings.json:', err.message);
  }
  return structuredClone(DEFAULT_SETTINGS);
}

export function saveSettings(partial) {
  const current = loadSettings();
  const next = {
    ...current,
    ...partial,
    customModelPaths: {
      ...current.customModelPaths,
      ...(partial.customModelPaths || {}),
    },
  };
  ensureDirectories();
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(next, null, 2), 'utf8');
  writeActivePresetEnv(next);
  return next;
}

export function writeActivePresetEnv(settings) {
  const preset = MODEL_PRESETS[settings.activePreset] || MODEL_PRESETS['turbo-uncensored'];
  const findRel = (role) => preset.files.find((f) => f.role === role)?.relativePath || '';
  const resolveContainerPath = (customVal, relPath) => {
    if (customVal && customVal.trim()) {
      return customVal.trim().startsWith('/') ? customVal.trim() : `/models/${customVal.trim()}`;
    }
    return `/models/${relPath}`;
  };

  const lines = [
    `# Auto-generated by Qwen-Image Studio (${new Date().toISOString()})`,
    `SD_PRESET="${preset.id}"`,
    `DIFFUSION_MODEL="${resolveContainerPath(settings.customModelPaths?.diffusion, findRel('diffusion'))}"`,
    `LLM_MODEL="${resolveContainerPath(settings.customModelPaths?.llm, findRel('llm'))}"`,
    `VAE_MODEL="${resolveContainerPath(settings.customModelPaths?.vae, findRel('vae'))}"`,
    `LLM_VISION="${resolveContainerPath(settings.customModelPaths?.vision, findRel('vision'))}"`,
  ];

  // Always write LF line endings for Linux container compatibility
  fs.writeFileSync(path.join(MODELS_DIR, 'active-preset.env'), `${lines.join('\n')}\n`, 'utf8');
}
