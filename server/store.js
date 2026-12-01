import fs from 'node:fs';
import path from 'node:path';
import { DB_FILE, OUTPUTS_DIR, THUMBS_DIR, ensureDirectories } from './config.js';

function readDb() {
  ensureDirectories();
  if (!fs.existsSync(DB_FILE)) {
    return { items: [] };
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
    return { items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch (err) {
    console.error('[store] Failed to parse db.json:', err.message);
    return { items: [] };
  }
}

function writeDb(data) {
  ensureDirectories();
  const tmpPath = `${DB_FILE}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_FILE);
}

export function listMedia({ type = 'all', favorite = false, search = '' } = {}) {
  const { items } = readDb();
  const q = search.trim().toLowerCase();
  return items
    .filter((item) => {
      if (type !== 'all' && item.type !== type) return false;
      if (favorite && !item.favorite) return false;
      if (q) {
        const hay = `${item.prompt || ''} ${item.enhancedPrompt || ''} ${item.title || ''} ${item.preset || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}

export function getMediaById(id) {
  const { items } = readDb();
  return items.find((item) => item.id === id) || null;
}

export function addMedia(record) {
  const db = readDb();
  db.items.unshift(record);
  writeDb(db);
  return record;
}

export function updateMedia(id, patch) {
  const db = readDb();
  const idx = db.items.findIndex((item) => item.id === id);
  if (idx === -1) return null;
  db.items[idx] = { ...db.items[idx], ...patch };
  writeDb(db);
  return db.items[idx];
}

export function deleteMedia(id) {
  const db = readDb();
  const idx = db.items.findIndex((item) => item.id === id);
  if (idx === -1) return null;
  const [removed] = db.items.splice(idx, 1);
  writeDb(db);

  if (removed.filename) {
    const filePath = path.join(OUTPUTS_DIR, path.basename(removed.filename));
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
  if (removed.thumbnailFilename) {
    const thumbPath = path.join(THUMBS_DIR, path.basename(removed.thumbnailFilename));
    if (fs.existsSync(thumbPath)) fs.unlinkSync(thumbPath);
  }
  return removed;
}
