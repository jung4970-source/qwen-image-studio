import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { TMP_DIR, ensureDirectories } from '../config.js';

export function runFfmpeg(args, { onStderr } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn('ffmpeg', ['-hide_banner', '-y', ...args], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (onStderr) onStderr(text);
    });
    proc.on('error', (err) => reject(new Error(`FFmpeg 실행 오류: ${err.message}`)));
    proc.on('close', (code) => {
      if (code === 0) resolve({ stderr });
      else reject(new Error(`FFmpeg 종료 코드 ${code}: ${stderr.slice(-600)}`));
    });
  });
}

export function probeMedia(filePath) {
  return new Promise((resolve) => {
    const proc = spawn(
      'ffprobe',
      ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let out = '';
    proc.stdout.on('data', (chunk) => {
      out += chunk.toString();
    });
    proc.on('error', () => resolve(null));
    proc.on('close', (code) => {
      if (code !== 0) return resolve(null);
      try {
        resolve(JSON.parse(out));
      } catch {
        resolve(null);
      }
    });
  });
}

function buildZoompanFilter({ width, height, durationSec, fps, motionEffect }) {
  const frames = Math.max(2, Math.round(durationSec * fps));
  const denom = Math.max(1, frames - 1);
  const upW = Math.min(3840, width * 2);
  const upH = Math.min(2160, height * 2);

  let zExpr = `1+0.16*(on/${denom})`;
  let xExpr = 'iw/2-(iw/zoom/2)';
  let yExpr = 'ih/2-(ih/zoom/2)';

  switch (motionEffect) {
    case 'zoom-out':
      zExpr = `1.18-0.18*(on/${denom})`;
      break;
    case 'pan-right':
      zExpr = '1.16';
      xExpr = `(iw-iw/zoom)*(on/${denom})`;
      break;
    case 'pan-left':
      zExpr = '1.16';
      xExpr = `(iw-iw/zoom)*(1-on/${denom})`;
      break;
    case 'ken-burns':
      zExpr = `1.04+0.16*(on/${denom})`;
      xExpr = `(iw-iw/zoom)*(0.15+0.7*(on/${denom}))`;
      yExpr = `(ih-ih/zoom)*(0.25+0.4*(on/${denom}))`;
      break;
    case 'breathe':
      zExpr = `1.06+0.06*sin(PI*on/${denom})`;
      break;
    case 'zoom-in':
    default:
      zExpr = `1+0.18*(on/${denom})`;
      break;
  }

  return [
    `scale=${upW}:${upH}:force_original_aspect_ratio=increase`,
    `crop=${upW}:${upH}`,
    `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${frames}:s=${width}x${height}:fps=${fps}`,
    'setsar=1',
  ].join(',');
}

function getColorGradeFilter(grade) {
  switch (grade) {
    case 'cinematic':
      return 'eq=contrast=1.08:saturation=1.12:brightness=-0.02,vignette=angle=PI/5';
    case 'noir':
      return 'hue=s=0,eq=contrast=1.22:brightness=-0.03,vignette=angle=PI/4';
    case 'warm':
      return 'colorbalance=rs=0.06:gs=0.02:bs=-0.06,eq=saturation=1.1,vignette=angle=PI/6';
    case 'cyberpunk':
      return 'colorbalance=rs=-0.04:gs=-0.02:bs=0.10:rh=0.08:bh=0.08,eq=contrast=1.12:saturation=1.25';
    case 'none':
    default:
      return null;
  }
}

export async function extractVideoThumbnail(videoPath, thumbPath) {
  await runFfmpeg([
    '-ss',
    '0.2',
    '-i',
    videoPath,
    '-frames:v',
    '1',
    '-q:v',
    '3',
    thumbPath,
  ]);
}

export async function animateSingleImage({
  imagePath,
  outputPath,
  thumbPath,
  width = 1024,
  height = 576,
  durationSec = 4,
  fps = 24,
  motionEffect = 'ken-burns',
  colorGrade = 'none',
}) {
  const safeW = Math.max(256, Math.min(1920, Math.round(width / 2) * 2));
  const safeH = Math.max(256, Math.min(1920, Math.round(height / 2) * 2));
  const safeDur = Math.max(1.5, Math.min(20, Number(durationSec) || 4));
  const safeFps = Math.max(12, Math.min(60, Number(fps) || 24));

  const filters = [
    buildZoompanFilter({
      width: safeW,
      height: safeH,
      durationSec: safeDur,
      fps: safeFps,
      motionEffect,
    }),
  ];
  const gradeFilter = getColorGradeFilter(colorGrade);
  if (gradeFilter) filters.push(gradeFilter);
  filters.push('format=yuv420p');

  await runFfmpeg([
    '-loop',
    '1',
    '-i',
    imagePath,
    '-vf',
    filters.join(','),
    '-t',
    String(safeDur),
    '-r',
    String(safeFps),
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '19',
    '-pix_fmt',
    'yuv420p',
    '-movflags',
    '+faststart',
    outputPath,
  ]);

  if (thumbPath) {
    await extractVideoThumbnail(outputPath, thumbPath);
  }

  return { width: safeW, height: safeH, durationSec: safeDur, fps: safeFps };
}

const VALID_XFADES = new Set([
  'fade',
  'dissolve',
  'smoothleft',
  'smoothright',
  'wipeleft',
  'wiperight',
  'circleopen',
  'radial',
  'fadeblack',
]);

export async function composeStoryboardVideo({
  frames, // [{ imagePath, motion }]
  outputPath,
  thumbPath,
  width = 1024,
  height = 576,
  clipDurationSec = 3,
  transitionDurationSec = 0.7,
  transitionType = 'dissolve',
  fps = 24,
  colorGrade = 'cinematic',
  onStage,
}) {
  ensureDirectories();
  if (!frames || frames.length === 0) {
    throw new Error('영상 합성에 필요한 이미지 프레임이 없습니다.');
  }
  if (frames.length === 1) {
    return animateSingleImage({
      imagePath: frames[0].imagePath,
      outputPath,
      thumbPath,
      width,
      height,
      durationSec: clipDurationSec,
      fps,
      motionEffect: frames[0].motion || 'ken-burns',
      colorGrade,
    });
  }

  const safeW = Math.max(256, Math.min(1920, Math.round(width / 2) * 2));
  const safeH = Math.max(256, Math.min(1920, Math.round(height / 2) * 2));
  const safeClipDur = Math.max(1.8, Math.min(12, Number(clipDurationSec) || 3));
  const safeTransDur = Math.max(0.2, Math.min(safeClipDur * 0.45, Number(transitionDurationSec) || 0.7));
  const safeFps = Math.max(12, Math.min(60, Number(fps) || 24));
  const xfade = VALID_XFADES.has(transitionType) ? transitionType : 'dissolve';

  const jobDir = path.join(TMP_DIR, `vid_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`);
  fs.mkdirSync(jobDir, { recursive: true });

  try {
    const clipPaths = [];
    for (let i = 0; i < frames.length; i += 1) {
      if (onStage) onStage(`모션 클립 렌더링 (${i + 1}/${frames.length})`);
      const clipPath = path.join(jobDir, `clip_${i}.mp4`);
      const vf = [
        buildZoompanFilter({
          width: safeW,
          height: safeH,
          durationSec: safeClipDur,
          fps: safeFps,
          motionEffect: frames[i].motion || 'ken-burns',
        }),
        'format=yuv420p',
      ].join(',');

      await runFfmpeg([
        '-loop',
        '1',
        '-i',
        frames[i].imagePath,
        '-vf',
        vf,
        '-t',
        String(safeClipDur),
        '-r',
        String(safeFps),
        '-c:v',
        'libx264',
        '-preset',
        'fast',
        '-crf',
        '17',
        '-pix_fmt',
        'yuv420p',
        clipPath,
      ]);
      clipPaths.push(clipPath);
    }

    if (onStage) onStage('전환 효과 및 최종 MP4 인코딩 중...');

    const inputs = [];
    for (const cp of clipPaths) {
      inputs.push('-i', cp);
    }

    const filterParts = [];
    for (let i = 0; i < clipPaths.length; i += 1) {
      filterParts.push(`[${i}:v]fps=${safeFps},format=yuv420p,settb=AVTB,setpts=PTS-STARTPTS[v${i}]`);
    }

    let prevLabel = 'v0';
    for (let i = 1; i < clipPaths.length; i += 1) {
      const offset = Number((i * (safeClipDur - safeTransDur)).toFixed(3));
      const outLabel = i === clipPaths.length - 1 ? 'vxf' : `x${i}`;
      filterParts.push(
        `[${prevLabel}][v${i}]xfade=transition=${xfade}:duration=${safeTransDur}:offset=${offset}[${outLabel}]`,
      );
      prevLabel = outLabel;
    }

    const gradeFilter = getColorGradeFilter(colorGrade);
    if (gradeFilter) {
      filterParts.push(`[${prevLabel}]${gradeFilter},format=yuv420p[vout]`);
    } else {
      filterParts.push(`[${prevLabel}]format=yuv420p[vout]`);
    }

    await runFfmpeg([
      ...inputs,
      '-filter_complex',
      filterParts.join(';'),
      '-map',
      '[vout]',
      '-r',
      String(safeFps),
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '19',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      outputPath,
    ]);

    if (thumbPath) {
      await extractVideoThumbnail(outputPath, thumbPath);
    }

    const totalDuration = Number(
      (clipPaths.length * safeClipDur - (clipPaths.length - 1) * safeTransDur).toFixed(2),
    );
    return { width: safeW, height: safeH, durationSec: totalDuration, fps: safeFps };
  } finally {
    fs.rmSync(jobDir, { recursive: true, force: true });
  }
}

export async function generateTestImageFrame({ outputPath, width = 1024, height = 1024, seed = 42, sceneIndex = 0 }) {
  const safeW = Math.max(256, Math.min(2048, Math.round(width / 2) * 2));
  const safeH = Math.max(256, Math.min(2048, Math.round(height / 2) * 2));
  const hueShift = ((Number(seed) || 42) * 37 + sceneIndex * 53) % 360;
  const phase = (sceneIndex * 0.9 + ((Number(seed) || 1) % 10) * 0.3).toFixed(2);

  // Pure procedural high-res cinematic test frame (zero font dependency)
  const geq =
    `r='clip(40+110*sin(2*PI*X/W+${phase})+70*cos(PI*Y/H+${phase}),0,255)':` +
    `g='clip(50+90*cos(2*PI*X/W*1.3-${phase})+85*sin(2*PI*Y/H+${phase}),0,255)':` +
    `b='clip(95+120*sin(PI*(X/W+Y/H)+${phase})+40*cos(3*PI*Y/H),0,255)'`;

  await runFfmpeg([
    '-f',
    'lavfi',
    '-i',
    `color=c=black:s=${safeW}x${safeH}:d=1`,
    '-vf',
    `format=rgb24,geq=${geq},hue=h=${hueShift},vignette=angle=PI/5`,
    '-frames:v',
    '1',
    outputPath,
  ]);
}

export async function callExternalVideoApi({ imageBuffer, prompt, durationSec, fps, externalVideoApiUrl }) {
  if (!externalVideoApiUrl) {
    throw new Error('외부 I2V 영상 API URL이 설정되지 않았습니다.');
  }
  const res = await fetch(externalVideoApiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt,
      image_base64: imageBuffer.toString('base64'),
      duration: durationSec,
      fps,
    }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`외부 I2V API 오류 (${res.status}): ${txt.slice(0, 240)}`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('video/')) {
    return Buffer.from(await res.arrayBuffer());
  }
  const json = await res.json();
  if (json.video_base64) {
    return Buffer.from(json.video_base64, 'base64');
  }
  if (json.url) {
    const dl = await fetch(json.url);
    if (!dl.ok) throw new Error(`외부 영상 다운로드 실패 (${dl.status})`);
    return Buffer.from(await dl.arrayBuffer());
  }
  throw new Error('외부 I2V API에서 video/mp4 바이너리 또는 video_base64/url 응답을 찾지 못했습니다.');
}
