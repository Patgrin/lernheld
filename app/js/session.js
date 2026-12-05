// Laufende Lerneinheit: Zustand lokal sichern (Displaysperre, Neuladen, offline), Aktionen an den
// Server senden oder – ohne Verbindung – in eine Warteschlange stellen (werden beim Sync als offline markiert).
import { call, rows, sb, serverNow } from './api.js';
import { kvGet, kvSet, kvDel } from './store.js';

let uid = null;
const listeners = new Set();
export function onSessionChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit() { for (const fn of listeners) { try { fn(); } catch (e) { console.error(e); } } }

export function initSession(userId) { uid = userId; }
const K = { active: () => `active:${uid}`, queue: () => `queue:${uid}`, errors: () => `syncErrors:${uid}` };

export async function getActive() { return uid ? (await kvGet(K.active())) ?? null : null; }
async function setActive(a) { if (a) await kvSet(K.active(), a); else await kvDel(K.active()); emit(); }
async function getQueue() { return (await kvGet(K.queue())) ?? []; }
async function setQueue(q) { await kvSet(K.queue(), q); }
export async function pendingOps() { return (await getQueue()).length; }
export async function syncErrors() { return (await kvGet(K.errors())) ?? []; }
export async function clearSyncErrors() { await kvDel(K.errors()); emit(); }

/** Sofort senden – oder bei fehlender Verbindung mit Gerätezeit in die Warteschlange */
async function sendOrQueue(fn, args) {
  const q = await getQueue();
  if (q.length === 0 && navigator.onLine) {
    try { return { data: await call(fn, { ...args, p_offline: false }), queued: false }; }
    catch (e) { if (!e.network) throw e; }
  }
  q.push({ id: crypto.randomUUID(), fn, args: { ...args, p_offline: true } });
  await setQueue(q);
  return { queued: true };
}

function mergeServer(active, s) {
  if (!active || !s || s.id !== active.id) return active;
  const serverIds = new Set(s.events.map((e) => e.id));
  const localOnly = active.events.filter((e) => !serverIds.has(e.id));
  return {
    ...active,
    status: s.status, synced: localOnly.length === 0,
    flags: s.flags, events: [...s.events.map((e) => ({ ...e, local: false })), ...localOnly],
  };
}

async function applyServer(s) {
  const a = await getActive();
  if (!a || !s || s.id !== a.id) return;
  const merged = mergeServer(a, s);
  // gestoppt und vollständig synchronisiert -> Entwurf liegt am Server, lokale Kopie entfällt
  if (merged.synced && !['running', 'paused'].includes(merged.status)) await setActive(null);
  else await setActive(merged);
}

let flushing = null;
export function flush() {
  if (!flushing) flushing = (async () => {
    try {
      for (;;) {
        const q = await getQueue();
        if (!q.length || !navigator.onLine) break;
        const op = q[0];
        try {
          const data = await call(op.fn, op.args);
          await applyServer(data);
        } catch (e) {
          if (e.network) break;
          const errs = await syncErrors();
          errs.push({ at: new Date().toISOString(), fn: op.fn, message: e.message, hint: e.hint });
          await kvSet(K.errors(), errs);
          if (op.fn === 'session_start') {
            // Einheit konnte nicht angelegt werden: Folgeaktionen dazu verwerfen, lokal als Konflikt behalten
            const rest = (await getQueue()).filter((o) => o.id !== op.id && o.args.p_session !== op.args.p_id);
            await setQueue(rest);
            const a = await getActive();
            if (a?.id === op.args.p_id) await setActive({ ...a, conflict: e.message });
            continue;
          }
        }
        const q2 = await getQueue();
        if (q2[0]?.id === op.id) { q2.shift(); await setQueue(q2); }
      }
      const a = await getActive();
      if (a && (await getQueue()).length === 0 && !a.conflict && navigator.onLine) await refreshFromServer();
    } finally { flushing = null; emit(); }
  })();
  return flushing;
}

/** Laufende Einheit vom Server übernehmen (anderes Gerät, Neuladen) */
export async function refreshFromServer() {
  if ((await getQueue()).length) return getActive();
  const local = await getActive();
  const act = await rows(sb.from('sessions').select('*').in('status', ['running', 'paused']).limit(1));
  if (act.length) {
    const s = act[0];
    const events = await rows(sb.from('session_events').select('id,kind,at,offline').eq('session_id', s.id).order('at'));
    await setActive({ id: s.id, subject_id: s.subject_id, goal: s.goal, exam_id: s.exam_id, task_id: s.task_id,
      status: s.status, flags: s.flags, events, synced: true });
  } else if (local && !local.conflict) {
    await setActive(null);
  }
  return getActive();
}

export async function startSession({ subject_id, goal, exam_id = null, task_id = null }) {
  const existing = await getActive();
  if (existing && ['running', 'paused'].includes(existing.status)) throw new Error('Es läuft bereits eine Lerneinheit.');
  const id = crypto.randomUUID(), ev = crypto.randomUUID(), at = new Date(serverNow()).toISOString();
  const a = { id, subject_id, goal, exam_id, task_id, status: 'running', flags: [], synced: false,
    events: [{ id: ev, kind: 'start', at, local: true }] };
  await setActive(a);
  try {
    const r = await sendOrQueue('session_start', { p_id: id, p_event_id: ev, p_subject: subject_id, p_goal: goal,
      p_exam: exam_id, p_task: task_id, p_client_at: at });
    if (!r.queued) await applyServer(r.data);
  } catch (e) {
    await setActive(null);
    if (e.hint === 'ACTIVE_EXISTS') await refreshFromServer();
    throw e;
  }
  return getActive();
}

const NEXT = { pause: 'paused', resume: 'running', stop: 'draft' };
export async function sessionEvent(kind) {
  const a = await getActive();
  if (!a) throw new Error('Keine laufende Lerneinheit.');
  const ev = crypto.randomUUID(), at = new Date(serverNow()).toISOString();
  await setActive({ ...a, status: NEXT[kind], synced: false, events: [...a.events, { id: ev, kind, at, local: true }] });
  try {
    const r = await sendOrQueue('session_event', { p_session: a.id, p_event_id: ev, p_kind: kind, p_client_at: at });
    if (!r.queued) await applyServer(r.data);
    return { id: a.id, queued: r.queued };
  } catch (e) {
    await setActive(a); // Zustand zurücksetzen
    if (e.hint === 'STATE') await refreshFromServer();
    throw e;
  }
}

/** Lokal festhängende Einheit (z. B. Konflikt beim Sync) entfernen */
export async function dropLocal() { await setActive(null); }

window.addEventListener('online', () => flush());
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') flush(); });
