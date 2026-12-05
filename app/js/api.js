// Verbindung zu Supabase: Anmeldung, RPC-Aufrufe, Fehlerübersetzung, Serverzeit.
import cfg from './config.js';

export const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'lernheld-auth' },
});

export const childEmail = (username) => `${username.trim().toLowerCase()}@${cfg.childEmailDomain}`;

export class ApiError extends Error {
  constructor(message, { hint = '', network = false, details = '' } = {}) {
    super(message); this.hint = hint; this.network = network; this.details = details;
  }
}

export function isNetworkError(error) {
  if (!error) return false;
  if (error.network) return true;
  const msg = String(error.message ?? error);
  return (!error.code && /fetch|network|load failed|timeout|abort/i.test(msg)) || (typeof navigator !== 'undefined' && !navigator.onLine);
}

function toApiError(error) {
  if (isNetworkError(error)) return new ApiError('Keine Verbindung zum Server. Bitte später erneut versuchen.', { network: true });
  if (error.code === 'PGRST301' || /JWT/i.test(error.message)) return new ApiError('Sitzung abgelaufen. Bitte neu anmelden.', { hint: 'AUTH' });
  return new ApiError(error.message || 'Unbekannter Fehler', { hint: error.hint || '', details: error.details || '' });
}

let serverOffset = 0;
export const serverNow = () => Date.now() + serverOffset;
function noteServerTime(data) {
  const t = data && typeof data === 'object' && data.server_now ? Date.parse(data.server_now) : null;
  if (t) serverOffset = t - Date.now();
}

export async function call(fn, args = {}) {
  let res;
  try { res = await sb.rpc(fn, args); } catch (e) { throw new ApiError('Keine Verbindung zum Server.', { network: true }); }
  if (res.error) throw toApiError(res.error);
  noteServerTime(res.data);
  return res.data;
}

/** Tabellenabfrage (nur Lesen; Zugriff wird serverseitig durch RLS begrenzt) */
export async function rows(query) {
  let res;
  try { res = await query; } catch (e) { throw new ApiError('Keine Verbindung zum Server.', { network: true }); }
  if (res.error) throw toApiError(res.error);
  return res.data ?? [];
}

export async function adminAction(body) {
  const res = await sb.functions.invoke('family-admin', { body });
  if (res.error) {
    let msg = res.error.message;
    try { const j = await res.error.context.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
    throw new ApiError(msg, { network: isNetworkError(res.error) });
  }
  return res.data;
}

export async function syncServerTime() {
  try { noteServerTime({ server_now: await call('server_now') }); } catch { /* offline */ }
}

const urlCache = new Map();
/** Kurzlebige, signierte Bild-URLs (1 h). Es gibt keine dauerhaft öffentlichen Links. */
export async function signedUrls(paths) {
  const now = Date.now();
  const need = paths.filter((p) => !(urlCache.get(p)?.exp > now + 60e3));
  if (need.length) {
    const { data, error } = await sb.storage.from('proofs').createSignedUrls(need, 3600);
    if (error) throw toApiError(error);
    for (const d of data ?? []) if (d.signedUrl) urlCache.set(d.path, { url: d.signedUrl, exp: now + 3600e3 });
  }
  return Object.fromEntries(paths.map((p) => [p, urlCache.get(p)?.url]));
}
export function clearUrlCache() { urlCache.clear(); }
