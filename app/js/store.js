// Lokaler Speicher (IndexedDB): laufende Einheit, Warteschlange für Offline-Aktionen, Foto-Entwürfe.
// Wird beim Abmelden vollständig gelöscht.
const DB_NAME = 'lernheld';
let dbp;
function open() {
  if (!dbp) dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('kv');
      const b = db.createObjectStore('blobs', { keyPath: 'id' });
      b.createIndex('target', 'targetId');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    fn(t.objectStore(store));
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const req2p = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export async function kvGet(key) { const db = await open(); return req2p(db.transaction('kv').objectStore('kv').get(key)); }
export async function kvSet(key, value) { return tx('kv', 'readwrite', (s) => { s.put(value, key); }); }
export async function kvDel(key) { return tx('kv', 'readwrite', (s) => { s.delete(key); }); }

export async function blobPut(rec) { return tx('blobs', 'readwrite', (s) => { s.put(rec); }); }
export async function blobGet(id) { const db = await open(); return req2p(db.transaction('blobs').objectStore('blobs').get(id)); }
export async function blobDel(id) { return tx('blobs', 'readwrite', (s) => { s.delete(id); }); }
export async function blobsFor(targetId) {
  const db = await open();
  const all = await req2p(db.transaction('blobs').objectStore('blobs').index('target').getAll(targetId));
  return all.sort((a, b) => a.created - b.created);
}
export async function allBlobs() { const db = await open(); return req2p(db.transaction('blobs').objectStore('blobs').getAll()); }

export async function clearAll() {
  await tx('kv', 'readwrite', (s) => { s.clear(); });
  await tx('blobs', 'readwrite', (s) => { s.clear(); });
}
