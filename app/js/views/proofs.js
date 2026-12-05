// Nachweis-Editor: Foto aufnehmen / Bild auswählen, Vorschau, Drehen, Entfernen, Upload-Status.
import { h, showError, confirmDialog } from '../ui.js';
import { MAX_PHOTOS, addLocal, rotateLocal, removeLocal, localPhotos, removeServerPhoto } from '../photos.js';
import { photoStrip } from './common.js';

export function proofEditor({ targetType, targetId, serverPhotos = [], editable = true, allowPdf = false, onChange }) {
  const root = h('div', { class: 'proofs' });
  const urls = new Map();

  async function render() {
    for (const u of urls.values()) URL.revokeObjectURL(u);
    urls.clear();
    const locals = await localPhotos(targetId);
    const server = serverPhotos.filter((p) => !p.deleted_at);
    const count = locals.length + server.length;
    root.replaceChildren(
      server.length ? photoStrip(server, {
        compareHint: false,
        onDelete: editable ? async (p) => {
          if (!(await confirmDialog('Dieses Foto entfernen?', { ok: 'Entfernen', danger: true }))) return;
          try { await removeServerPhoto(p); p.deleted_at = new Date().toISOString(); render(); onChange?.(); } catch (e) { showError(e); }
        } : null,
      }) : null,
      locals.length ? h('div', { class: 'photos' }, locals.map((r) => {
        const isPdf = r.mime === 'application/pdf';
        const url = URL.createObjectURL(r.blob); urls.set(r.id, url);
        return h('div', { class: `photo local st-${r.status}` },
          isPdf ? h('div', { class: 'pdf' }, '📄 ', r.name ?? 'PDF') : h('img', { src: url, alt: 'Vorschau' }),
          h('span', { class: 'up-state' }, r.status === 'uploading' ? 'Lädt hoch …' : r.status === 'error' ? `Fehler: ${r.error ?? ''}` : 'Noch nicht gesendet'),
          editable && h('div', { class: 'photo-tools' },
            !isPdf && h('button', { class: 'mini', title: 'Drehen', onclick: async () => { try { await rotateLocal(r.id); render(); } catch (e) { showError(e); } } }, '⟳ Drehen'),
            h('button', { class: 'mini', title: 'Entfernen', onclick: async () => { await removeLocal(r.id); render(); onChange?.(); } }, '✕ Entfernen')));
      })) : null,
      editable && count < MAX_PHOTOS ? h('div', { class: 'row wrap' },
        picker('📷 Foto aufnehmen', true), picker(allowPdf ? '🖼️ Bild/Datei auswählen' : '🖼️ Bild auswählen', false)) : null,
      editable ? h('small', { class: 'hint' }, `${count}/${MAX_PHOTOS} Fotos. Falls die Kamera nicht erlaubt ist: „Bild auswählen“ funktioniert immer – in den Geräteeinstellungen kann der Kamerazugriff wieder erlaubt werden.`) : null,
    );
  }

  function picker(label, camera) {
    const input = h('input', { type: 'file', accept: allowPdf && !camera ? 'image/*,application/pdf' : 'image/*', multiple: !camera, hidden: true });
    if (camera) input.setAttribute('capture', 'environment');
    input.addEventListener('change', async () => {
      const files = [...input.files];
      input.value = '';
      for (const file of files) {
        try { await addLocal({ targetType, targetId, file, serverCount: serverPhotos.filter((p) => !p.deleted_at).length, allowPdf }); }
        catch (e) { showError(e); break; }
      }
      await render(); onChange?.();
    });
    return h('label', { class: 'btn secondary file-btn' }, label, input);
  }

  render();
  root.refresh = render;
  return root;
}
