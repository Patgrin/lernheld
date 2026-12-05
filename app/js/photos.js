// Foto-Nachweise: lokal vorbereiten (verkleinern, drehen), in IndexedDB sichern, dann hochladen.
// Ein fehlgeschlagener Upload verliert nichts; Wiederholungen nutzen dieselbe ID (keine Duplikate).
import { sb, call } from './api.js';
import { blobPut, blobGet, blobDel, blobsFor } from './store.js';

export const MAX_PHOTOS = 5;
const MAX_EDGE = 1600;
const MAX_UPLOAD = 6 * 1024 * 1024;
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', ''];

export async function sha256Hex(blob) {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function loadImage(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* Fallback */ }
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}

/** Verkleinert auf max. 1600 px Kantenlänge (gut lesbar) und dreht um rotation*90° */
export async function renderImage(original, rotation = 0) {
  const img = await loadImage(original);
  const w0 = img.width, h0 = img.height;
  const scale = Math.min(1, MAX_EDGE / Math.max(w0, h0));
  const w = Math.round(w0 * scale), h = Math.round(h0 * scale);
  const rot = ((rotation % 4) + 4) % 4;
  const canvas = document.createElement('canvas');
  canvas.width = rot % 2 ? h : w;
  canvas.height = rot % 2 ? w : h;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 2);
  ctx.drawImage(img, -w / 2, -h / 2, w, h);
  img.close?.();
  let quality = 0.82, blob;
  do {
    blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', quality));
    quality -= 0.12;
  } while (blob && blob.size > 1.5 * 1024 * 1024 && quality > 0.4);
  if (!blob) throw new Error('Bild konnte nicht verarbeitet werden.');
  return blob;
}

export async function localPhotos(targetId) { return blobsFor(targetId); }

export async function addLocal({ targetType, targetId, file, serverCount = 0, allowPdf = false }) {
  const existing = await blobsFor(targetId);
  if (existing.length + serverCount >= MAX_PHOTOS) throw new Error(`Höchstens ${MAX_PHOTOS} Fotos pro Eintrag.`);
  const isPdf = file.type === 'application/pdf';
  if (isPdf && !allowPdf) throw new Error('Hier sind nur Bilder möglich.');
  if (!isPdf && !IMAGE_TYPES.includes(file.type) && !file.type.startsWith('image/')) throw new Error('Dieser Dateityp wird nicht unterstützt.');
  if (file.size > 40 * 1024 * 1024) throw new Error('Die Datei ist zu groß.');
  const sha256 = await sha256Hex(file);
  const rec = { id: crypto.randomUUID(), targetType, targetId, original: file, rotation: 0, sha256,
    mime: isPdf ? 'application/pdf' : 'image/jpeg', status: 'local', created: Date.now(), name: file.name };
  rec.blob = isPdf ? file : await renderImage(file, 0);
  if (rec.blob.size > MAX_UPLOAD) throw new Error('Die Datei ist zu groß (max. 6 MB).');
  await blobPut(rec);
  return rec;
}

export async function rotateLocal(id) {
  const rec = await blobGet(id);
  if (!rec || rec.mime === 'application/pdf') return;
  rec.rotation = (rec.rotation + 1) % 4;
  rec.blob = await renderImage(rec.original, rec.rotation);
  rec.status = 'local';
  await blobPut(rec);
}

export async function removeLocal(id) { await blobDel(id); }

/** Lädt alle noch lokalen Nachweise hoch und registriert sie. Wirft bei Fehlern; der Rest bleibt erhalten. */
export async function uploadAll({ targetType, targetId, familyId, childId, onProgress }) {
  const recs = await blobsFor(targetId);
  let failed = 0;
  for (const rec of recs) {
    const ext = rec.mime === 'application/pdf' ? 'pdf' : 'jpg';
    const path = `${familyId}/${childId}/${rec.id}.${ext}`;
    try {
      rec.status = 'uploading'; await blobPut(rec); onProgress?.();
      const up = await sb.storage.from('proofs').upload(path, rec.blob, { contentType: rec.mime, upsert: false, cacheControl: '3600' });
      if (up.error && !/exist|duplicate/i.test(up.error.message)) throw new Error(up.error.message);
      await call('register_photo', {
        p_id: rec.id, p_session: targetType === 'session' ? targetId : null, p_achievement: targetType === 'achievement' ? targetId : null,
        p_path: path, p_sha256: rec.sha256, p_mime: rec.mime, p_size: rec.blob.size,
      });
      await blobDel(rec.id);
    } catch (e) {
      failed++;
      rec.status = 'error'; rec.error = e.network ? 'Keine Verbindung' : e.message;
      await blobPut(rec);
    }
    onProgress?.();
  }
  if (failed) throw new Error(failed === 1 ? 'Ein Foto konnte nicht hochgeladen werden. Dein Entwurf ist gespeichert – bitte erneut versuchen.'
    : `${failed} Fotos konnten nicht hochgeladen werden. Dein Entwurf ist gespeichert – bitte erneut versuchen.`);
}

/** Server-Foto entfernen (Kind: nur vor Einreichen; Eltern: jederzeit). Buchungen bleiben erhalten. */
export async function removeServerPhoto(photo) {
  await call('remove_photo', { p_id: photo.id });
  await sb.storage.from('proofs').remove([photo.path]);
}
