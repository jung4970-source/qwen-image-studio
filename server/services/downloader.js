import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { MODEL_PRESETS, MODELS_DIR, ensureDirectories, loadSettings } from '../config.js';

export const downloadEvents = new EventEmitter();
downloadEvents.setMaxListeners(50);

const activeDownloads = new Map(); // relativePath -> state + abortController

function emitProgress(payload) {
  downloadEvents.emit('progress', payload);
}

export function getModelsStatus(settings = loadSettings()) {
  ensureDirectories();
  const presets = Object.values(MODEL_PRESETS).map((preset) => {
    const files = preset.files.map((file) => {
      const fullPath = path.join(MODELS_DIR, file.relativePath);
      const partPath = `${fullPath}.part`;
      const exists = fs.existsSync(fullPath);
      const stat = exists ? fs.statSync(fullPath) : null;
      const partStat = !exists && fs.existsSync(partPath) ? fs.statSync(partPath) : null;
      const active = activeDownloads.get(file.relativePath);

      const installed = Boolean(exists && stat.size > 1024 * 1024);
      const currentBytes = active
        ? active.downloadedBytes
        : installed
          ? stat.size
          : partStat
            ? partStat.size
            : 0;

      return {
        ...file,
        fullPath,
        installed,
        currentBytes,
        totalBytes: active?.totalBytes || file.sizeBytes,
        percent: file.sizeBytes ? Math.min(100, Math.round((currentBytes / file.sizeBytes) * 1000) / 10) : 0,
        status: active ? active.status : installed ? 'installed' : partStat ? 'partial' : 'missing',
        speedBps: active?.speedBps || 0,
        error: active?.error || null,
      };
    });

    const requiredReady = files.filter((f) => f.required).every((f) => f.installed);
    const totalRequiredBytes = files.filter((f) => f.required).reduce((acc, f) => acc + f.sizeBytes, 0);
    const downloadedRequiredBytes = files
      .filter((f) => f.required)
      .reduce((acc, f) => acc + Math.min(f.currentBytes, f.sizeBytes), 0);

    return {
      ...preset,
      active: settings.activePreset === preset.id,
      requiredReady,
      totalRequiredBytes,
      downloadedRequiredBytes,
      files,
    };
  });

  // Also scan any user-placed local files inside MODELS_DIR
  const discovered = [];
  for (const sub of ['diffusion_models', 'text_encoders', 'vae']) {
    const dir = path.join(MODELS_DIR, sub);
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (entry.endsWith('.part')) continue;
      const fp = path.join(dir, entry);
      const st = fs.statSync(fp);
      if (st.isFile()) {
        discovered.push({
          category: sub,
          relativePath: `${sub}/${entry}`,
          sizeBytes: st.size,
        });
      }
    }
  }

  return {
    modelsDir: MODELS_DIR,
    activePreset: settings.activePreset,
    presets,
    discovered,
    anyDownloading: Array.from(activeDownloads.values()).some((d) => d.status === 'downloading'),
  };
}

export async function downloadModelFile({ presetId, role, hfToken }) {
  ensureDirectories();
  const preset = MODEL_PRESETS[presetId];
  if (!preset) throw new Error(`알 수 없는 프리셋입니다: ${presetId}`);
  const file = preset.files.find((f) => f.role === role);
  if (!file) throw new Error(`프리셋에 해당 파일(${role})이 없습니다.`);

  const existing = activeDownloads.get(file.relativePath);
  if (existing && existing.status === 'downloading') {
    return { alreadyRunning: true, relativePath: file.relativePath };
  }

  const destPath = path.join(MODELS_DIR, file.relativePath);
  const partPath = `${destPath}.part`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });

  if (fs.existsSync(destPath) && fs.statSync(destPath).size >= file.sizeBytes * 0.99) {
    return { alreadyInstalled: true, relativePath: file.relativePath };
  }

  const controller = new AbortController();
  const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0;

  const state = {
    presetId,
    role,
    relativePath: file.relativePath,
    status: 'downloading',
    downloadedBytes: existingBytes,
    totalBytes: file.sizeBytes,
    speedBps: 0,
    error: null,
    controller,
  };
  activeDownloads.set(file.relativePath, state);

  // Fire-and-forget async stream download
  (async () => {
    try {
      const headers = { 'User-Agent': 'qwen-image-studio/1.0' };
      const token = hfToken || loadSettings().hfToken;
      if (token) headers.Authorization = `Bearer ${token}`;
      if (existingBytes > 0) headers.Range = `bytes=${existingBytes}-`;

      const res = await fetch(file.url, { headers, redirect: 'follow', signal: controller.signal });

      if (!res.ok && res.status !== 206) {
        throw new Error(`Hugging Face 응답 오류: HTTP ${res.status} ${res.statusText}`);
      }

      const isResumed = res.status === 206 && existingBytes > 0;
      const contentLength = Number(res.headers.get('content-length') || 0);
      if (contentLength > 0) {
        state.totalBytes = isResumed ? existingBytes + contentLength : contentLength;
      }

      const writeStream = fs.createWriteStream(partPath, { flags: isResumed ? 'a' : 'w' });
      if (!isResumed) state.downloadedBytes = 0;

      const reader = res.body.getReader();
      let lastTick = Date.now();
      let bytesSinceTick = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const ok = writeStream.write(Buffer.from(value));
        if (!ok) {
          await new Promise((resolve) => writeStream.once('drain', resolve));
        }
        state.downloadedBytes += value.byteLength;
        bytesSinceTick += value.byteLength;

        const now = Date.now();
        if (now - lastTick >= 500) {
          state.speedBps = Math.round((bytesSinceTick / (now - lastTick)) * 1000);
          lastTick = now;
          bytesSinceTick = 0;
          emitProgress({
            relativePath: state.relativePath,
            status: state.status,
            downloadedBytes: state.downloadedBytes,
            totalBytes: state.totalBytes,
            percent: state.totalBytes ? Math.min(100, Math.round((state.downloadedBytes / state.totalBytes) * 1000) / 10) : 0,
            speedBps: state.speedBps,
          });
        }
      }

      await new Promise((resolve, reject) => {
        writeStream.end((err) => (err ? reject(err) : resolve()));
      });

      fs.renameSync(partPath, destPath);
      state.status = 'installed';
      state.speedBps = 0;
      emitProgress({
        relativePath: state.relativePath,
        status: 'installed',
        downloadedBytes: state.totalBytes,
        totalBytes: state.totalBytes,
        percent: 100,
        speedBps: 0,
      });
      activeDownloads.delete(file.relativePath);
    } catch (err) {
      if (controller.signal.aborted) {
        state.status = 'cancelled';
        state.error = '사용자가 다운로드를 중지했습니다.';
      } else {
        state.status = 'error';
        state.error = err.message;
      }
      state.speedBps = 0;
      emitProgress({
        relativePath: state.relativePath,
        status: state.status,
        downloadedBytes: state.downloadedBytes,
        totalBytes: state.totalBytes,
        percent: state.totalBytes ? Math.min(100, Math.round((state.downloadedBytes / state.totalBytes) * 1000) / 10) : 0,
        speedBps: 0,
        error: state.error,
      });
      if (state.status === 'cancelled') {
        activeDownloads.delete(file.relativePath);
      }
    }
  })();

  return { started: true, relativePath: file.relativePath };
}

export async function downloadPresetRequired({ presetId, includeVision = false, hfToken }) {
  const preset = MODEL_PRESETS[presetId];
  if (!preset) throw new Error(`알 수 없는 프리셋입니다: ${presetId}`);
  const targets = preset.files.filter((f) => f.required || (includeVision && f.role === 'vision'));
  const results = [];
  for (const file of targets) {
    const r = await downloadModelFile({ presetId, role: file.role, hfToken });
    results.push(r);
  }
  return results;
}

export function cancelDownload(relativePath) {
  const active = activeDownloads.get(relativePath);
  if (!active) return false;
  active.controller.abort();
  return true;
}
