// Anzeige von Punkten, Euro und Dauer. 1 Punkt = 1 Cent; 1.000 Punkte = 10 €.
const nf = new Intl.NumberFormat('de-DE'); // Tausenderpunkt: 1.000

export function fmtPoints(n) { return nf.format(n ?? 0); }

export function euro(points) {
  const cents = Math.round(points ?? 0);
  const sign = cents < 0 ? '−' : '';
  const abs = Math.abs(cents);
  return `${sign}${nf.format(Math.floor(abs / 100))},${String(abs % 100).padStart(2, '0')} €`;
}

/** Stoppuhr-Anzeige: 05:07 bzw. 1:05:07 */
export function clock(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Lesbare Dauer: „1 h 5 min“, „19 min“, „45 s“ */
export function duration(sec) {
  sec = Math.max(0, Math.round(sec ?? 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  if (m) return s && m < 5 ? `${m} min ${s} s` : `${m} min`;
  return `${s} s`;
}

/** Punkte für eine Lernzeit inkl. Restzeit (wie serverseitig): volle Blöcke zählen, Rest bleibt erhalten */
export function timePoints(bankSeconds, addSeconds, blockSeconds, pointsPerBlock) {
  const total = bankSeconds + addSeconds;
  const blocks = Math.floor(total / blockSeconds);
  return { points: blocks * pointsPerBlock, rest: total - blocks * blockSeconds };
}

export function gradePoints(rule, kind, grade) {
  if (!rule || grade == null) return null;
  return rule.grade_points?.[kind]?.[grade - 1] ?? 0;
}

export function level(lifetime, levelPoints = 1000) {
  const l = Math.max(0, lifetime);
  return { level: 1 + Math.floor(l / levelPoints), progress: l % levelPoints, of: levelPoints };
}

export const KIND_LABEL = { schularbeit: 'Schularbeit', test: 'Test', portfolio: 'Portfolio', referat: 'Referat' };
export const STATUS_LABEL = {
  running: 'Läuft', paused: 'Pause', draft: 'Entwurf', submitted: 'Eingereicht', approved: 'Freigegeben',
  query: 'Rückfrage', rejected: 'Abgelehnt', discarded: 'Verworfen',
  requested: 'Angefragt', paid: 'Ausgezahlt', withdrawn: 'Zurückgezogen', planned: 'Geplant', cancelled: 'Abgesagt',
};
export const FLAG_LABEL = {
  long: 'Lange Einheit – Dauer prüfen', offline: 'Offline erfasst', conflict: 'Widersprüchliche Zeit',
  corrected: 'Zeit korrigiert', manual: 'Manuell nachgetragen',
};
export const LEDGER_LABEL = { time: 'Lernzeit', grade: 'Note', bonus: 'Bonus', correction: 'Gegenbuchung', payout: 'Auszahlung' };
