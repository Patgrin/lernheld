// Aktive Lernzeit aus gespeicherten Zeitpunkten. Der sekündliche Takt der Oberfläche dient nur der Anzeige.

/** events: [{kind:'start'|'pause'|'resume'|'stop', at: ISO|ms}] */
export function activeSeconds(events, nowMs = Date.now()) {
  const evs = [...events].map((e) => ({ kind: e.kind, t: typeof e.at === 'number' ? e.at : Date.parse(e.at) }))
    .sort((a, b) => a.t - b.t);
  let running = null, total = 0;
  for (const e of evs) {
    if (e.kind === 'start' || e.kind === 'resume') { if (running == null) running = e.t; }
    else if (running != null) { total += Math.max(0, e.t - running); running = null; }
  }
  if (running != null) total += Math.max(0, nowMs - running);
  return Math.floor(total / 1000);
}

export function timerState(events) {
  if (!events?.length) return null;
  const last = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1).kind;
  return last === 'stop' ? 'stopped' : last === 'pause' ? 'paused' : 'running';
}

/** Sekunden seit dem letzten Start/Weiterlernen (für den Pausenvorschlag) */
export function currentStretch(events, nowMs = Date.now()) {
  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const last = sorted.at(-1);
  if (!last || (last.kind !== 'start' && last.kind !== 'resume')) return 0;
  return Math.floor((nowMs - Date.parse(last.at)) / 1000);
}
