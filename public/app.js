const state = {
  activeTab: 'image',
  imgStyle: 'cinematic',
  imgWidth: 1024,
  imgHeight: 1024,
  vidMode: 'storyboard',
  storyboardScenes: [],
  animateSourceId: null,
  extSourceId: null,
  stitchIds: [],
  galleryFilter: 'all',
  gallerySearch: '',
  media: [],
  modelsData: null,
  settings: null,
  status: null,
  currentImageMedia: null,
  currentVideoMedia: null,
  videoLoop: true,
  isAdmin: window.location.pathname.startsWith('/admin/make-image'),
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => Array.from(document.querySelectorAll(sel));

function formatBytes(bytes) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i += 1;
  }
  return `${n.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`;
}

function formatDuration(sec) {
  if (!sec && sec !== 0) return '';
  const s = Math.round(sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function toast(message, type = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  $('#toast-container').appendChild(el);
  setTimeout(() => el.remove(), 4200);
}

const BASE_PATH = window.location.pathname.startsWith('/admin/make-image')
  ? '/admin/make-image'
  : window.location.pathname.startsWith('/make-image')
    ? '/make-image'
    : '';
const withBase = (p) => `${BASE_PATH}${p.startsWith('/') ? p : `/${p}`}`;

async function api(url, opts = {}) {
  const res = await fetch(withBase(url), opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

// ==================== Navigation ====================
function switchTab(tabName) {
  state.activeTab = tabName;
  $$('.nav-tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === tabName));
  $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tabName}`));
  if (tabName === 'gallery') renderGallery();
  if (tabName === 'video') renderVideoPickers();
  if (tabName === 'optimizer') renderOptimizerHistory();
}

function initNavigation() {
  $$('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  for (const pillId of ['#pill-gpu', '#pill-ollama', '#pill-models']) {
    $(pillId)?.addEventListener('click', async () => {
      await refreshStatus();
      toast('시스템 상태를 새로고침했습니다.', 'info');
    });
  }
  $('#btn-goto-gallery-img').addEventListener('click', () => {
    state.galleryFilter = 'image';
    syncFilterPills();
    switchTab('gallery');
  });
  $('#btn-goto-gallery-vid').addEventListener('click', () => {
    state.galleryFilter = 'video';
    syncFilterPills();
    switchTab('gallery');
  });
}

// ==================== System Status & SSE ====================
async function refreshStatus() {
  try {
    const data = await api('/api/status');
    state.status = data;
    state.settings = data.settings;
    state.isAdmin = Boolean(data.isAdmin) || window.location.pathname.startsWith('/admin/make-image');
    const adminBadge = $('#pill-admin-mode');
    if (adminBadge) adminBadge.classList.toggle('hidden', !state.isAdmin);
    if (state.activeTab === 'gallery') renderGallery();

    const gpuPill = $('#pill-gpu');
    gpuPill.className = `pill ${data.inference.online ? 'pill-ok' : 'pill-warn'}`;
    $('#pill-gpu-text').textContent = data.inference.online
      ? `GPU 온라인 (${data.inference.provider})`
      : `GPU 대기 (${data.inference.provider})`;

    const ollamaPill = $('#pill-ollama');
    ollamaPill.className = `pill ${data.ollama.online ? 'pill-cyan' : 'pill-muted'}`;
    $('#pill-ollama-text').textContent = data.ollama.online
      ? `Ollama (${data.settings.ollamaModel})`
      : 'Ollama 오프라인';

    const modPill = $('#pill-models');
    modPill.className = `pill ${data.modelsSummary.requiredReady ? 'pill-ok' : 'pill-warn'}`;
    $('#pill-models-text').textContent = data.modelsSummary.anyDownloading
      ? '모델 다운로드 중...'
      : data.modelsSummary.requiredReady
        ? '모델 준비됨'
        : '모델 다운로드 필요';

    const isTurbo = data.settings.activePreset === 'turbo-uncensored';
    $('#img-preset-badge').textContent = isTurbo ? 'Turbo Uncensored (8 steps)' : 'Standard Uncensored (Q4_K_M)';
    if (!state.presetDefaultsApplied) {
      $('#img-steps').value = isTurbo ? '8' : '25';
      $('#img-cfg').value = isTurbo ? '1.0' : '2.5';
      state.presetDefaultsApplied = true;
    }
    populateOptimizerOllamaModels(data.ollama?.models || [], data.settings.ollamaModel);
  } catch (err) {
    console.error('status error:', err);
  }
}

let activeJobId = null;
let jobPollTimer = null;
const handledJobIds = new Set();

async function handleJobUpdate(job) {
  if (!job) return;
  renderJobStrip(job);

  if (job.status === 'running') {
    activeJobId = job.id;
    ensureJobPolling();
    return;
  }

  if (activeJobId === job.id) {
    activeJobId = null;
    stopJobPolling();
  }

  if (handledJobIds.has(job.id)) return;
  handledJobIds.add(job.id);

  if (job.status === 'done' && job.resultId) {
    toast(`${job.type === 'video' ? '영상' : '이미지'} 생성이 완료되었습니다!`, 'ok');
    await loadMedia();
    const created = state.media.find((m) => m.id === job.resultId);
    if (created) {
      if (created.type === 'image') showImageOnStage(created);
      if (created.type === 'video') showVideoOnStage(created);
    }
    setTimeout(() => {
      if (!activeJobId) $('#job-strip').classList.add('hidden');
    }, 2500);
  } else if (job.status === 'error') {
    toast(job.error || '생성 중 오류가 발생했습니다.', 'error');
    setTimeout(() => {
      if (!activeJobId) $('#job-strip').classList.add('hidden');
    }, 4500);
  }
}

function ensureJobPolling() {
  if (jobPollTimer) return;
  jobPollTimer = setInterval(async () => {
    if (!activeJobId) return stopJobPolling();
    try {
      const { jobs } = await api('/api/jobs');
      const job = (jobs || []).find((j) => j.id === activeJobId);
      if (job) await handleJobUpdate(job);
    } catch {
      // ignore transient poll error
    }
  }, 1000);
}

function stopJobPolling() {
  if (jobPollTimer) {
    clearInterval(jobPollTimer);
    jobPollTimer = null;
  }
}

function connectSSE() {
  const es = new EventSource(withBase('/api/events'));

  es.addEventListener('init', (e) => {
    const payload = JSON.parse(e.data);
    if (payload.models) {
      state.modelsData = payload.models;
      if (state.activeTab === 'models') renderModelPresets();
    }
    const running = (payload.jobs || []).find((j) => j.status === 'running');
    if (running) handleJobUpdate(running);
  });

  es.addEventListener('job', async (e) => {
    const job = JSON.parse(e.data);
    await handleJobUpdate(job);
  });

  es.addEventListener('download', (e) => {
    const dl = JSON.parse(e.data);
    if (!state.modelsData) return;
    for (const preset of state.modelsData.presets) {
      for (const file of preset.files) {
        if (file.relativePath === dl.relativePath) {
          file.status = dl.status;
          file.currentBytes = dl.downloadedBytes;
          file.totalBytes = dl.totalBytes || file.sizeBytes;
          file.percent = dl.percent;
          file.speedBps = dl.speedBps || 0;
          file.installed = dl.status === 'installed';
          file.error = dl.error || null;
        }
      }
      preset.requiredReady = preset.files.filter((f) => f.required).every((f) => f.installed);
    }
    if (state.activeTab === 'models') renderModelPresets();
    if (dl.status === 'installed') {
      toast(`모델 파일 다운로드 완료: ${dl.relativePath}`, 'ok');
      refreshStatus();
    } else if (dl.status === 'error') {
      toast(`다운로드 오류: ${dl.error}`, 'error');
      refreshStatus();
    }
  });
}

function renderJobStrip(job) {
  const strip = $('#job-strip');
  if (!job) {
    strip.classList.add('hidden');
    return;
  }
  strip.classList.remove('hidden');
  $('#job-strip-title').textContent = `${job.type === 'video' ? '🎬 영상' : '🖼️ 이미지'}: ${job.title}`;
  $('#job-strip-stage').textContent = job.status === 'error' ? `오류: ${job.error}` : job.stage;
  $('#job-strip-bar').style.width = `${job.progress || 10}%`;
  $('#job-strip-pct').textContent = `${job.progress || 0}%`;
}

// ==================== Media Loading & Stages ====================
async function loadMedia() {
  const data = await api('/api/media');
  state.media = data.items || [];
  $('#gallery-count').textContent = String(state.media.length);
  renderRecentStrips();
  if (state.activeTab === 'gallery') renderGallery();
  if (state.activeTab === 'video') renderVideoPickers();
}

function renderRecentStrips() {
  const images = state.media.filter((m) => m.type === 'image').slice(0, 14);
  const videos = state.media.filter((m) => m.type === 'video').slice(0, 14);

  const imgStrip = $('#recent-images-strip');
  imgStrip.innerHTML = images.length
    ? images
        .map(
          (m) => `
      <div class="film-thumb ${state.currentImageMedia?.id === m.id ? 'active' : ''}" data-id="${m.id}" title="${escapeHtml(m.title)}">
        <img src="${withBase(`/api/media/${m.id}/thumb`)}" loading="lazy" alt="" />
      </div>`,
        )
        .join('')
    : '<span class="muted small">아직 생성된 이미지가 없습니다.</span>';

  imgStrip.querySelectorAll('.film-thumb').forEach((el) => {
    el.addEventListener('click', () => {
      const m = state.media.find((x) => x.id === el.dataset.id);
      if (m) showImageOnStage(m);
    });
  });

  const vidStrip = $('#recent-videos-strip');
  vidStrip.innerHTML = videos.length
    ? videos
        .map(
          (m) => `
      <div class="film-thumb ${state.currentVideoMedia?.id === m.id ? 'active' : ''}" data-id="${m.id}" title="${escapeHtml(m.title)}">
        <img src="${withBase(`/api/media/${m.id}/thumb`)}" loading="lazy" alt="" />
        <span class="film-badge">${formatDuration(m.durationSec)}</span>
      </div>`,
        )
        .join('')
    : '<span class="muted small">아직 생성된 영상이 없습니다.</span>';

  vidStrip.querySelectorAll('.film-thumb').forEach((el) => {
    el.addEventListener('click', () => {
      const m = state.media.find((x) => x.id === el.dataset.id);
      if (m) showVideoOnStage(m);
    });
  });
}

function showImageOnStage(media) {
  state.currentImageMedia = media;
  $('#img-stage-viewport').innerHTML = `<img src="${withBase(`/api/media/${media.id}/stream`)}" alt="${escapeHtml(media.title)}" />`;
  $('#img-stage-actions').classList.remove('hidden');
  $('#btn-stage-download').href = withBase(`/api/media/${media.id}/download`);
  $('#btn-stage-download').download = media.filename;

  const metaEl = $('#img-stage-meta');
  metaEl.classList.remove('hidden');
  metaEl.innerHTML = `
    <div><strong>프롬프트:</strong> ${escapeHtml(media.prompt || '')}</div>
    ${media.enhancedPrompt ? `<div><strong>Ollama 확장:</strong> ${escapeHtml(media.enhancedPrompt)}</div>` : ''}
    <div class="meta-tags">
      <span class="meta-tag">${media.width}×${media.height}</span>
      <span class="meta-tag">Seed: ${media.seed ?? '-'}</span>
      <span class="meta-tag">Steps: ${media.steps ?? '-'}</span>
      <span class="meta-tag">CFG: ${media.cfgScale ?? '-'}</span>
      <span class="meta-tag">${formatBytes(media.sizeBytes)}</span>
      <span class="meta-tag">${escapeHtml(media.provider || '')}</span>
    </div>
  `;
  renderRecentStrips();
}

function showVideoOnStage(media) {
  state.currentVideoMedia = media;
  const vp = $('#vid-stage-viewport');
  vp.innerHTML = `
    <video id="active-video-player" controls autoplay ${state.videoLoop ? 'loop' : ''} playsinline preload="metadata"
      poster="${withBase(`/api/media/${media.id}/thumb`)}">
      <source src="${withBase(`/api/media/${media.id}/stream`)}" type="video/mp4" />
    </video>
  `;
  const videoEl = $('#active-video-player');
  videoEl.playbackRate = Number($('#vp-speed').value || 1);

  $('#vid-stage-actions').classList.remove('hidden');
  $('#vid-player-toolbar').classList.remove('hidden');
  $('#btn-vid-download').href = withBase(`/api/media/${media.id}/download`);
  $('#btn-vid-download').download = media.filename;
  $('#vid-player-stats').textContent = `${media.width}×${media.height} · ${media.fps || 24}fps · ${formatDuration(media.durationSec)} · ${formatBytes(media.sizeBytes)}`;

  const metaEl = $('#vid-stage-meta');
  metaEl.classList.remove('hidden');
  metaEl.innerHTML = `
    <div><strong>영상 프롬프트:</strong> ${escapeHtml(media.prompt || media.title)}</div>
    <div class="meta-tags">
      <span class="meta-tag">전환: ${escapeHtml(media.transitionType || '-')}</span>
      <span class="meta-tag">모션: ${escapeHtml(media.motionEffect || '-')}</span>
      <span class="meta-tag">색보정: ${escapeHtml(media.colorGrade || 'none')}</span>
      <span class="meta-tag">${escapeHtml(media.provider || '')}</span>
    </div>
  `;
  renderRecentStrips();
}

// ==================== Tab 1: Image Controls ====================
function initImageControls() {
  $$('#img-style-chips .style-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      $$('#img-style-chips .style-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      state.imgStyle = chip.dataset.style;
    });
  });

  $$('#img-res-presets .res-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      $$('#img-res-presets .res-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.imgWidth = Number(btn.dataset.w);
      state.imgHeight = Number(btn.dataset.h);
    });
  });

  $('#btn-rand-seed').addEventListener('click', () => {
    $('#img-seed').value = String(Math.floor(Math.random() * 2147483647));
  });

  $('#img-strength').addEventListener('input', (e) => {
    $('#img-strength-val').textContent = e.target.value;
  });

  $('#btn-enhance-img').addEventListener('click', async () => {
    const prompt = $('#img-prompt').value.trim();
    if (!prompt) return toast('먼저 프롬프트를 입력해 주세요.', 'warn');
    const btn = $('#btn-enhance-img');
    btn.disabled = true;
    btn.textContent = '✨ Ollama 변환 중...';
    try {
      const res = await api('/api/prompt/enhance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, style: state.imgStyle, mode: 'image' }),
      });
      $('#img-prompt').value = res.enhanced;
      toast('Ollama로 프롬프트를 고도화했습니다.', 'ok');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '✨ Ollama 프롬프트 고도화';
    }
  });

  $('#btn-generate-img').addEventListener('click', async () => {
    const prompt = $('#img-prompt').value.trim();
    if (!prompt) return toast('프롬프트를 입력해 주세요.', 'warn');

    const fd = new FormData();
    fd.append('prompt', prompt);
    fd.append('negativePrompt', $('#img-negative').value.trim());
    fd.append('width', String(state.imgWidth));
    fd.append('height', String(state.imgHeight));
    fd.append('steps', $('#img-steps').value);
    fd.append('cfgScale', $('#img-cfg').value);
    fd.append('seed', $('#img-seed').value);
    fd.append('style', state.imgStyle);
    fd.append('strength', $('#img-strength').value);
    fd.append('autoEnhance', String($('#img-auto-enhance').checked));
    fd.append('previewMode', String($('#img-preview-mode').checked));

    const refInput = $('#img-ref-file');
    if (refInput.files && refInput.files[0]) {
      fd.append('referenceImage', refInput.files[0]);
    }

    const btn = $('#btn-generate-img');
    btn.disabled = true;
    try {
      const { job } = await api('/api/generate/image', { method: 'POST', body: fd });
      handleJobUpdate(job);
      toast('이미지 생성 작업을 시작했습니다.', 'info');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('#btn-stage-animate').addEventListener('click', () => {
    if (!state.currentImageMedia) return;
    sendImageToVideoTab(state.currentImageMedia.id);
  });
}

function sendImageToVideoTab(mediaId) {
  state.animateSourceId = mediaId;
  setVideoSubmode('animate');
  switchTab('video');
  renderVideoPickers();
  toast('선택한 이미지를 단일 이미지 모션 모드에 연결했습니다.', 'info');
}

// ==================== Tab 2: Video Controls ====================
function setVideoSubmode(mode) {
  state.vidMode = mode;
  $$('#vid-mode-tabs .submode-btn').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $$('.vid-mode-section').forEach((s) => s.classList.toggle('active', s.id === `vid-sec-${mode}`));
}

function renderStoryboardScenes() {
  const list = $('#storyboard-scene-list');
  if (!state.storyboardScenes.length) {
    list.innerHTML =
      '<div class="muted small">위에서 <strong>Ollama 스토리보드 분할</strong>을 눌러 장면을 미리 확인·편집하거나 바로 생성할 수 있습니다.</div>';
    return;
  }
  const motions = [
    ['ken-burns', 'Ken Burns'],
    ['zoom-in', '줌인'],
    ['zoom-out', '줌아웃'],
    ['pan-right', '우측 패닝'],
    ['pan-left', '좌측 패닝'],
    ['breathe', '호흡 줌'],
  ];

  list.innerHTML = state.storyboardScenes
    .map(
      (s, i) => `
    <div class="scene-card" data-index="${i}">
      <div class="scene-card-head">
        <span class="chip">#${i + 1}</span>
        <input type="text" class="sc-caption" value="${escapeHtml(s.caption)}" placeholder="장면 제목" />
        <select class="sc-motion">
          ${motions.map(([v, lbl]) => `<option value="${v}" ${s.motion === v ? 'selected' : ''}>${lbl}</option>`).join('')}
        </select>
        <button type="button" class="btn btn-xs btn-danger sc-del">✕</button>
      </div>
      <textarea rows="2" class="sc-prompt">${escapeHtml(s.prompt)}</textarea>
    </div>`,
    )
    .join('');

  list.querySelectorAll('.scene-card').forEach((card) => {
    const idx = Number(card.dataset.index);
    card.querySelector('.sc-caption').addEventListener('input', (e) => {
      state.storyboardScenes[idx].caption = e.target.value;
    });
    card.querySelector('.sc-motion').addEventListener('change', (e) => {
      state.storyboardScenes[idx].motion = e.target.value;
    });
    card.querySelector('.sc-prompt').addEventListener('input', (e) => {
      state.storyboardScenes[idx].prompt = e.target.value;
    });
    card.querySelector('.sc-del').addEventListener('click', () => {
      state.storyboardScenes.splice(idx, 1);
      renderStoryboardScenes();
    });
  });
}

function renderVideoPickers() {
  const images = state.media.filter((m) => m.type === 'image');

  const buildSinglePicker = (containerSel, selectedId, onPick) => {
    const box = $(containerSel);
    if (!images.length) {
      box.innerHTML = '<div class="muted small" style="grid-column: 1 / -1; padding: 12px;">선택 가능한 이미지가 없습니다. 먼저 이미지를 생성하거나 업로드하세요.</div>';
      return;
    }
    box.innerHTML = images
      .map(
        (m) => `
      <div class="picker-item ${selectedId === m.id ? 'selected' : ''}" data-id="${m.id}" title="${escapeHtml(m.title)}">
        <img src="${withBase(`/api/media/${m.id}/thumb`)}" loading="lazy" alt="" />
      </div>`,
      )
      .join('');
    box.querySelectorAll('.picker-item').forEach((el) => {
      el.addEventListener('click', () => {
        onPick(el.dataset.id);
        renderVideoPickers();
      });
    });
  };

  buildSinglePicker('#vid-animate-picker', state.animateSourceId, (id) => {
    state.animateSourceId = id;
  });
  buildSinglePicker('#vid-ext-picker', state.extSourceId, (id) => {
    state.extSourceId = id;
  });

  // Multi-select stitch picker
  const stitchBox = $('#vid-stitch-picker');
  $('#stitch-selected-count').textContent = String(state.stitchIds.length);
  if (!images.length) {
    stitchBox.innerHTML = '<div class="muted small" style="grid-column: 1 / -1; padding: 12px;">이미지가 없습니다.</div>';
    return;
  }
  stitchBox.innerHTML = images
    .map((m) => {
      const order = state.stitchIds.indexOf(m.id);
      return `
      <div class="picker-item ${order >= 0 ? 'selected' : ''}" data-id="${m.id}" title="${escapeHtml(m.title)}">
        <img src="${withBase(`/api/media/${m.id}/thumb`)}" loading="lazy" alt="" />
        ${order >= 0 ? `<span class="picker-order">${order + 1}</span>` : ''}
      </div>`;
    })
    .join('');

  stitchBox.querySelectorAll('.picker-item').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.id;
      const idx = state.stitchIds.indexOf(id);
      if (idx >= 0) state.stitchIds.splice(idx, 1);
      else state.stitchIds.push(id);
      renderVideoPickers();
    });
  });
}

function initVideoControls() {
  $$('#vid-mode-tabs .submode-btn').forEach((btn) => {
    btn.addEventListener('click', () => setVideoSubmode(btn.dataset.mode));
  });

  $('#btn-gen-storyboard').addEventListener('click', async () => {
    const prompt = $('#vid-prompt').value.trim();
    if (!prompt) return toast('영상 콘셉트 프롬프트를 입력해 주세요.', 'warn');
    const btn = $('#btn-gen-storyboard');
    btn.disabled = true;
    btn.textContent = '🎬 분할 중...';
    try {
      const res = await api('/api/prompt/storyboard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          sceneCount: Number($('#vid-scene-count').value),
          style: $('#vid-style').value,
        }),
      });
      state.storyboardScenes = res.scenes || [];
      renderStoryboardScenes();
      toast(
        res.source === 'ollama'
          ? `Ollama로 ${state.storyboardScenes.length}개 스토리보드 장면을 생성했습니다.`
          : '기본 스토리보드 장면을 구성했습니다.',
        'ok',
      );
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '🎬 Ollama 스토리보드 분할';
    }
  });

  $('#btn-add-scene').addEventListener('click', () => {
    state.storyboardScenes.push({
      caption: `장면 ${state.storyboardScenes.length + 1}`,
      prompt: $('#vid-prompt').value.trim() || 'cinematic wide shot, atmospheric lighting',
      motion: 'ken-burns',
    });
    renderStoryboardScenes();
  });

  $('#btn-clear-stitch').addEventListener('click', () => {
    state.stitchIds = [];
    renderVideoPickers();
  });

  $('#vid-quick-upload').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadLocalMedia(file, (media) => {
      if (media.type === 'image') {
        state.animateSourceId = media.id;
        renderVideoPickers();
      }
    });
    e.target.value = '';
  });

  $('#btn-generate-vid').addEventListener('click', async () => {
    const [w, h] = $('#vid-res').value.split('x').map(Number);
    const payload = {
      mode: state.vidMode,
      width: w,
      height: h,
      fps: Number($('#vid-fps').value),
      clipDurationSec: Number($('#vid-clip-dur').value),
      transitionType: $('#vid-transition').value,
      colorGrade: $('#vid-grade').value,
      motionEffect: $('#vid-motion-effect').value,
      style: $('#vid-style').value,
      previewMode: $('#vid-preview-mode').checked,
    };

    if (state.vidMode === 'storyboard') {
      payload.prompt = $('#vid-prompt').value.trim();
      payload.sceneCount = Number($('#vid-scene-count').value);
      payload.chainReference = $('#vid-chain-ref').checked;
      payload.saveKeyframes = $('#vid-save-kf').checked;
      if (state.storyboardScenes.length > 0) {
        payload.scenes = state.storyboardScenes;
      } else if (!payload.prompt) {
        return toast('영상 콘셉트 프롬프트를 입력해 주세요.', 'warn');
      }
    } else if (state.vidMode === 'animate') {
      if (!state.animateSourceId) return toast('애니메이션할 이미지를 선택해 주세요.', 'warn');
      payload.sourceMediaId = state.animateSourceId;
    } else if (state.vidMode === 'stitch') {
      if (state.stitchIds.length < 2) return toast('이어붙일 이미지를 2장 이상 선택해 주세요.', 'warn');
      payload.mediaIds = [...state.stitchIds];
    } else if (state.vidMode === 'external-i2v') {
      if (!state.extSourceId) return toast('원본 이미지를 선택해 주세요.', 'warn');
      payload.sourceMediaId = state.extSourceId;
      payload.prompt = $('#vid-ext-prompt').value.trim();
    }

    const btn = $('#btn-generate-vid');
    btn.disabled = true;
    try {
      const { job } = await api('/api/generate/video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      handleJobUpdate(job);
      toast('영상 제작 작업을 시작했습니다.', 'info');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Custom Video Player Controls
  $('#btn-vp-play').addEventListener('click', () => {
    const v = $('#active-video-player');
    if (!v) return;
    if (v.paused) v.play();
    else v.pause();
  });

  $('#btn-vp-loop').addEventListener('click', () => {
    state.videoLoop = !state.videoLoop;
    const btn = $('#btn-vp-loop');
    btn.classList.toggle('active', state.videoLoop);
    btn.textContent = state.videoLoop ? '🔁 반복 켜짐' : '🔁 반복 꺼짐';
    const v = $('#active-video-player');
    if (v) v.loop = state.videoLoop;
  });

  $('#vp-speed').addEventListener('change', (e) => {
    const v = $('#active-video-player');
    if (v) v.playbackRate = Number(e.target.value);
  });

  $('#btn-vid-snapshot').addEventListener('click', () => {
    const v = $('#active-video-player');
    if (!v || !v.videoWidth) return toast('영상이 로드된 후 캡처할 수 있습니다.', 'warn');
    captureVideoSnapshot(v, state.currentVideoMedia?.filename || 'video');
  });
}

function captureVideoSnapshot(videoEl, baseName) {
  const canvas = document.createElement('canvas');
  canvas.width = videoEl.videoWidth;
  canvas.height = videoEl.videoHeight;
  canvas.getContext('2d').drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  const link = document.createElement('a');
  link.href = canvas.toDataURL('image/png');
  link.download = `${baseName.replace(/\.[^.]+$/, '')}-frame.png`;
  link.click();
  toast('현재 영상 프레임을 PNG로 저장했습니다.', 'ok');
}

// ==================== Tab 3: Gallery & Lightbox ====================
function syncFilterPills() {
  $$('#gallery-filters .filter-pill').forEach((p) => {
    p.classList.toggle('active', p.dataset.filter === state.galleryFilter);
  });
}

function renderGallery() {
  const grid = $('#gallery-grid');
  const q = state.gallerySearch.trim().toLowerCase();
  const filtered = state.media.filter((item) => {
    if (state.galleryFilter === 'image' && item.type !== 'image') return false;
    if (state.galleryFilter === 'video' && item.type !== 'video') return false;
    if (state.galleryFilter === 'favorite' && !item.favorite) return false;
    if (q) {
      const hay = `${item.title || ''} ${item.prompt || ''} ${item.enhancedPrompt || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  if (!filtered.length) {
    grid.innerHTML =
      '<div class="empty-stage" style="grid-column: 1 / -1; margin: 20px auto;"><div class="empty-icon">🗂️</div><h3>표시할 미디어가 없습니다</h3><p>이미지와 영상을 생성하거나 상단의 파일 업로드 버튼으로 로컬 미디어를 추가해 보세요.</p></div>';
    return;
  }

  grid.innerHTML = filtered
    .map(
      (item) => `
    <article class="media-card" data-id="${item.id}">
      <div class="media-thumb" data-action="open">
        <img src="${withBase(`/api/media/${item.id}/thumb`)}" loading="lazy" alt="${escapeHtml(item.title)}" />
        <span class="media-type-badge ${item.type}">${item.type === 'video' ? `🎬 ${formatDuration(item.durationSec)}` : '🖼️ PNG'}</span>
        ${item.type === 'video' ? '<div class="play-overlay">▶</div>' : ''}
      </div>
      <div class="media-card-body">
        <div class="media-card-title" title="${escapeHtml(item.prompt || item.title)}">${escapeHtml(item.title || item.filename)}</div>
        <div class="media-card-sub">
          <span>${item.width}×${item.height}</span>
          <span>${formatBytes(item.sizeBytes)}</span>
        </div>
        <div class="media-card-actions">
          <button type="button" class="btn btn-xs btn-secondary" data-action="fav" title="즐겨찾기">${item.favorite ? '★' : '☆'}</button>
          ${item.type === 'image' ? '<button type="button" class="btn btn-xs btn-secondary" data-action="animate" title="이 이미지로 영상 제작">🎬</button>' : ''}
          <a class="btn btn-xs btn-primary" href="${withBase(`/api/media/${item.id}/download`)}" download="${escapeHtml(item.filename)}" style="flex:1">⬇ 다운로드</a>
          ${state.isAdmin ? '<button type="button" class="btn btn-xs btn-danger" data-action="delete" title="관리자 삭제">🗑</button>' : ''}
        </div>
      </div>
    </article>`,
    )
    .join('');

  grid.querySelectorAll('.media-card').forEach((card) => {
    const id = card.dataset.id;
    const item = state.media.find((x) => x.id === id);
    if (!item) return;

    card.querySelector('[data-action="open"]').addEventListener('click', () => openMediaModal(item));
    card.querySelector('[data-action="fav"]').addEventListener('click', async () => {
      await api(`/api/media/${id}/favorite`, { method: 'PATCH' });
      await loadMedia();
    });
    const animBtn = card.querySelector('[data-action="animate"]');
    if (animBtn) {
      animBtn.addEventListener('click', () => sendImageToVideoTab(id));
    }
    const delBtn = card.querySelector('[data-action="delete"]');
    if (delBtn) {
      delBtn.addEventListener('click', async () => {
        if (!confirm('이 미디어 파일을 삭제하시겠습니까?')) return;
        try {
          await api(`/api/media/${id}`, { method: 'DELETE' });
          toast('삭제되었습니다.', 'info');
          await loadMedia();
        } catch (err) {
          toast(`삭제 실패: ${err.message}`, 'error');
        }
      });
    }
  });
}

function openMediaModal(item) {
  $('#modal-title').textContent = item.title || item.filename;
  const wrap = $('#modal-media-wrap');

  if (item.type === 'video') {
    wrap.innerHTML = `
      <video id="modal-video-el" controls autoplay loop playsinline poster="${withBase(`/api/media/${item.id}/thumb`)}">
        <source src="${withBase(`/api/media/${item.id}/stream`)}" type="video/mp4" />
      </video>`;
  } else {
    wrap.innerHTML = `<img src="${withBase(`/api/media/${item.id}/stream`)}" alt="${escapeHtml(item.title)}" />`;
  }

  const actions = $('#modal-actions');
  actions.innerHTML = `
    <a class="btn btn-primary" href="${withBase(`/api/media/${item.id}/download`)}" download="${escapeHtml(item.filename)}">⬇ 파일 다운로드 (${item.type === 'video' ? 'MP4' : 'PNG'})</a>
    ${item.type === 'image' ? '<button type="button" class="btn btn-secondary" id="modal-btn-animate">🎬 이 이미지로 영상 제작</button>' : '<button type="button" class="btn btn-secondary" id="modal-btn-snap">📸 현재 프레임 PNG 캡처</button>'}
    <button type="button" class="btn btn-secondary" id="modal-btn-reuse">📋 프롬프트 재사용</button>
    ${state.isAdmin ? '<button type="button" class="btn btn-danger" id="modal-btn-del">🗑 삭제</button>' : ''}
  `;

  $('#modal-btn-animate')?.addEventListener('click', () => {
    closeMediaModal();
    sendImageToVideoTab(item.id);
  });
  $('#modal-btn-snap')?.addEventListener('click', () => {
    const v = $('#modal-video-el');
    if (v && v.videoWidth) captureVideoSnapshot(v, item.filename);
  });
  $('#modal-btn-reuse').addEventListener('click', () => {
    closeMediaModal();
    if (item.type === 'video') {
      $('#vid-prompt').value = item.prompt || '';
      switchTab('video');
    } else {
      $('#img-prompt').value = item.prompt || '';
      if (item.seed !== undefined && item.seed !== null) $('#img-seed').value = String(item.seed);
      switchTab('image');
    }
    toast('프롬프트를 입력창에 불러왔습니다.', 'info');
  });
  $('#modal-btn-del')?.addEventListener('click', async () => {
    if (!confirm('이 파일을 삭제하시겠습니까?')) return;
    try {
      await api(`/api/media/${item.id}`, { method: 'DELETE' });
      closeMediaModal();
      toast('삭제되었습니다.', 'info');
      await loadMedia();
    } catch (err) {
      toast(`삭제 실패: ${err.message}`, 'error');
    }
  });

  $('#modal-meta-list').innerHTML = `
    <div class="meta-kv"><strong>프롬프트</strong><span>${escapeHtml(item.prompt || '-')}</span></div>
    ${item.enhancedPrompt ? `<div class="meta-kv"><strong>Ollama 확장 프롬프트</strong><span>${escapeHtml(item.enhancedPrompt)}</span></div>` : ''}
    <div class="meta-kv"><strong>해상도 / 크기</strong><span>${item.width}×${item.height} · ${formatBytes(item.sizeBytes)}${item.durationSec ? ` · ${item.durationSec}초 (${item.fps || 24}fps)` : ''}</span></div>
    <div class="meta-kv"><strong>생성 정보</strong><span>Seed: ${item.seed ?? '-'} · Steps: ${item.steps ?? '-'} · CFG: ${item.cfgScale ?? '-'}</span></div>
    <div class="meta-kv"><strong>엔진 / 프리셋</strong><span>${escapeHtml(item.provider || '-')} / ${escapeHtml(item.preset || '-')}</span></div>
    <div class="meta-kv"><strong>생성 시각</strong><span>${new Date(item.createdAt).toLocaleString('ko-KR')}</span></div>
  `;

  $('#media-modal').classList.remove('hidden');
}

function closeMediaModal() {
  $('#media-modal').classList.add('hidden');
  $('#modal-media-wrap').innerHTML = '';
}

async function uploadLocalMedia(file, onDone) {
  const fd = new FormData();
  fd.append('file', file);
  try {
    const res = await api('/api/media/upload', { method: 'POST', body: fd });
    toast(`업로드 완료: ${file.name}`, 'ok');
    await loadMedia();
    if (onDone) onDone(res.media);
  } catch (err) {
    toast(err.message, 'error');
  }
}

function initGalleryControls() {
  $$('#gallery-filters .filter-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      state.galleryFilter = pill.dataset.filter;
      syncFilterPills();
      renderGallery();
    });
  });

  $('#gallery-search').addEventListener('input', (e) => {
    state.gallerySearch = e.target.value;
    renderGallery();
  });

  $('#gallery-upload-input').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await uploadLocalMedia(file);
    e.target.value = '';
  });

  $('#modal-close').addEventListener('click', closeMediaModal);
  $('#media-modal').addEventListener('click', (e) => {
    if (e.target.id === 'media-modal') closeMediaModal();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeMediaModal();
  });
}

// ==================== Tab 4: Uncensored Prompt Optimizer ====================
const OPT_HISTORY_KEY = 'qwen_studio_opt_history_v1';
let lastOptParams = null;

function populateOptimizerOllamaModels(ollamaModels, defaultModel) {
  const sel = $('#opt-ollama-model');
  if (!sel) return;
  const prev = sel.value;
  const names = new Set((ollamaModels || []).map((m) => m.name).filter((n) => !/embed/i.test(n)));
  if (defaultModel) names.add(defaultModel);
  if (!names.size) names.add('qwen3:8b');
  const arr = Array.from(names);
  // Prefer uncensored/abliterated model automatically if present
  const uncensoredModel = arr.find((n) => /uncensored|abliterated/i.test(n));
  const chosen = prev && names.has(prev) ? prev : uncensoredModel || defaultModel || arr[0];
  sel.innerHTML = arr
    .map((n) => `<option value="${escapeHtml(n)}" ${n === chosen ? 'selected' : ''}>${escapeHtml(n)}${/uncensored|abliterated/i.test(n) ? ' (Uncensored 추천)' : ''}</option>`)
    .join('');
}

function loadOptimizerHistory() {
  try {
    const arr = JSON.parse(localStorage.getItem(OPT_HISTORY_KEY) || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function saveOptimizerHistoryItem(entry) {
  const list = loadOptimizerHistory().filter((x) => x.korean !== entry.korean);
  list.unshift(entry);
  localStorage.setItem(OPT_HISTORY_KEY, JSON.stringify(list.slice(0, 12)));
  renderOptimizerHistory();
}

function renderOptimizerHistory() {
  const box = $('#opt-history-list');
  if (!box) return;
  const items = loadOptimizerHistory();
  if (!items.length) {
    box.innerHTML = '<div class="muted small">아직 최적화 기록이 없습니다.</div>';
    return;
  }
  box.innerHTML = items
    .map(
      (item, idx) => `
    <div class="opt-history-item" data-idx="${idx}">
      <div class="opt-history-kr">${escapeHtml(item.korean)}</div>
      <div class="opt-history-en">${escapeHtml(item.positive)}</div>
    </div>`,
    )
    .join('');

  box.querySelectorAll('.opt-history-item').forEach((el) => {
    el.addEventListener('click', () => {
      const item = items[Number(el.dataset.idx)];
      if (!item) return;
      $('#opt-korean-input').value = item.korean || '';
      $('#opt-out-positive').value = item.positive || '';
      $('#opt-out-negative').value = item.negative || '';
      lastOptParams = item.recommendedParams || null;
      syncOptimizerActionButtons();
      toast('이전 최적화 프롬프트를 불러왔습니다.', 'info');
    });
  });
}

function syncOptimizerActionButtons() {
  const hasPos = Boolean($('#opt-out-positive')?.value.trim());
  $('#btn-opt-generate-now').disabled = !hasPos;
  $('#btn-opt-send-image').disabled = !hasPos;
  $('#btn-opt-send-video').disabled = !hasPos;
}

function applyOptimizedToImageTab() {
  const pos = $('#opt-out-positive').value.trim();
  const neg = $('#opt-out-negative').value.trim();
  if (!pos) return false;

  $('#img-prompt').value = pos;
  $('#img-negative').value = neg;
  $('#img-auto-enhance').checked = false;

  if (lastOptParams) {
    if (lastOptParams.steps) $('#img-steps').value = String(lastOptParams.steps);
    if (lastOptParams.cfgScale !== undefined) $('#img-cfg').value = String(lastOptParams.cfgScale);
    if (lastOptParams.width && lastOptParams.height) {
      state.imgWidth = Number(lastOptParams.width);
      state.imgHeight = Number(lastOptParams.height);
      $$('#img-res-presets .res-btn').forEach((b) => {
        const match = Number(b.dataset.w) === state.imgWidth && Number(b.dataset.h) === state.imgHeight;
        b.classList.toggle('active', match);
      });
    }
  }
  return true;
}

function initOptimizerControls() {
  renderOptimizerHistory();

  $('#opt-fidelity-mode').addEventListener('change', (e) => {
    const is2D = e.target.value === 'anime-2d' || e.target.value === 'webtoon-manga';
    $('#opt-natural-realism').checked = !is2D;
    $('#opt-natural-realism').disabled = is2D;
  });

  $('#btn-opt-clear').addEventListener('click', () => {
    $('#opt-korean-input').value = '';
    $('#opt-korean-input').focus();
  });

  $('#opt-out-positive').addEventListener('input', syncOptimizerActionButtons);

  $('#btn-copy-pos').addEventListener('click', () => {
    const val = $('#opt-out-positive').value.trim();
    if (!val) return toast('복사할 프롬프트가 없습니다.', 'warn');
    navigator.clipboard?.writeText(val);
    toast('최적화 영문 프롬프트를 복사했습니다.', 'ok');
  });

  $('#btn-copy-neg').addEventListener('click', () => {
    const val = $('#opt-out-negative').value.trim();
    if (!val) return toast('복사할 네거티브 프롬프트가 없습니다.', 'warn');
    navigator.clipboard?.writeText(val);
    toast('네거티브 프롬프트를 복사했습니다.', 'ok');
  });

  $('#btn-opt-clear-history').addEventListener('click', () => {
    localStorage.removeItem(OPT_HISTORY_KEY);
    renderOptimizerHistory();
    toast('최적화 기록을 비웠습니다.', 'info');
  });

  $('#btn-run-optimize').addEventListener('click', async () => {
    const prompt = $('#opt-korean-input').value.trim();
    if (!prompt) return toast('최적화할 한글 프롬프트를 입력해 주세요.', 'warn');

    const btn = $('#btn-run-optimize');
    btn.disabled = true;
    btn.textContent = '🔥 Qwen-Image 2.1 Uncensored 최적화 변환 중...';
    $('#opt-source-badge').textContent = '변환 중...';

    try {
      const res = await api('/api/prompt/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          prompt,
          fidelityMode: $('#opt-fidelity-mode').value,
          shot: $('#opt-shot').value,
          lighting: $('#opt-lighting').value,
          keepUnfiltered: $('#opt-keep-unfiltered').checked,
          antiCensorNegative: $('#opt-anti-censor').checked,
          naturalRealism: $('#opt-natural-realism').checked,
          preserveTypography: $('#opt-preserve-text').checked,
          bypassOllama: $('#opt-bypass-ollama').checked,
          model: $('#opt-ollama-model').value,
        }),
      });

      $('#opt-out-positive').value = res.positive || '';
      $('#opt-out-negative').value = res.negative || '';
      lastOptParams = res.recommendedParams || null;

      const sourceLabel =
        res.source === 'direct-bypass'
          ? '한글 원문 직통 (Ollama 미경유 · 누락 0%)'
          : res.source === 'ollama'
            ? 'Ollama Uncensored 최적화 완료'
            : res.source === 'ollama-literal'
              ? '직역 보강 패스 완료'
              : 'Abliterated 직통 패스 완료';
      $('#opt-source-badge').textContent = sourceLabel;

      const recBar = $('#opt-recommend-bar');
      recBar.classList.remove('hidden');
      const rp = res.recommendedParams || {};
      $('#opt-recommend-tags').innerHTML = `
        <span class="meta-tag">추천 해상도: ${rp.width || 1024}×${rp.height || 1024}</span>
        <span class="meta-tag">추천 Steps: ${rp.steps || 25}</span>
        <span class="meta-tag">추천 CFG: ${rp.cfgScale ?? 2.5}</span>
      `;
      $('#opt-notes-list').innerHTML = (res.notes || [])
        .map((n) => `<li>${escapeHtml(n)}</li>`)
        .join('');

      saveOptimizerHistoryItem({
        korean: prompt,
        positive: res.positive,
        negative: res.negative,
        recommendedParams: res.recommendedParams,
        createdAt: new Date().toISOString(),
      });

      syncOptimizerActionButtons();
      toast('Qwen-Image-2.1 Uncensored 프롬프트 최적화를 완료했습니다.', 'ok');
    } catch (err) {
      $('#opt-source-badge').textContent = '오류';
      toast(err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '🔥 Qwen-Image 2.1 Uncensored 최적화 실행';
    }
  });

  $('#btn-opt-send-image').addEventListener('click', () => {
    if (!applyOptimizedToImageTab()) return;
    switchTab('image');
    toast('최적화 프롬프트와 추천 설정을 이미지 생성 탭에 반영했습니다.', 'ok');
  });

  $('#btn-opt-generate-now').addEventListener('click', async () => {
    if (!applyOptimizedToImageTab()) return;
    switchTab('image');
    $('#btn-generate-img').click();
  });

  $('#btn-opt-send-video').addEventListener('click', () => {
    const pos = $('#opt-out-positive').value.trim();
    if (!pos) return;
    $('#vid-prompt').value = pos;
    setVideoSubmode('storyboard');
    switchTab('video');
    toast('최적화 프롬프트를 영상 제작 탭으로 보냈습니다.', 'ok');
  });
}

// Keep safe no-op for SSE init while models tab is temporarily hidden
function renderModelPresets() {}

// ==================== Bootstrap ====================
async function boot() {
  initNavigation();
  initImageControls();
  initVideoControls();
  initGalleryControls();
  initOptimizerControls();
  connectSSE();

  await Promise.all([refreshStatus(), loadMedia()]);
  if (state.media.length > 0) {
    const firstImg = state.media.find((m) => m.type === 'image');
    const firstVid = state.media.find((m) => m.type === 'video');
    if (firstImg) showImageOnStage(firstImg);
    if (firstVid) showVideoOnStage(firstVid);
  }
  setInterval(refreshStatus, 15000);
}

boot();
