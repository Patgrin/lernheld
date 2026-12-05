// Kalenderrechnung in Europe/Vienna. Datumswerte sind ISO-Strings (YYYY-MM-DD) und werden
// rein kalendarisch gerechnet (UTC-Mitternacht als Träger) – Sommerzeitwechsel spielen keine Rolle.
export const TZ = 'Europe/Vienna';

const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' });

export function viennaDate(ts = Date.now()) {
  return dayFmt.format(new Date(ts));
}
export const todayISO = (now = Date.now()) => viennaDate(now);

export function addDays(iso, n) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** a - b in Kalendertagen */
export function diffDays(a, b) {
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 864e5);
}

export function prepStart(examDate, leadDays) {
  return addDays(examDate, -leadDays);
}

/** Montag der Woche (Wochen beginnen am Montag) */
export function weekStart(iso) {
  const wd = (new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7;
  return addDays(iso, -wd);
}

const WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
const WD_LONG = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const MONTHS = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];

export function fmtDate(iso, { weekday = true, year = true } = {}) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  const wd = WD[new Date(iso + 'T00:00:00Z').getUTCDay()];
  return `${weekday ? wd + ', ' : ''}${d}.${m}.${year ? y : ''}`;
}
export function weekdayLong(iso) { return WD_LONG[new Date(iso + 'T00:00:00Z').getUTCDay()]; }
export function monthName(m) { return MONTHS[m - 1]; }

export function fmtDateTime(ts) {
  if (!ts) return '';
  return new Intl.DateTimeFormat('de-AT', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}
export function fmtTime(ts) {
  return new Intl.DateTimeFormat('de-AT', { timeZone: TZ, hour: '2-digit', minute: '2-digit' }).format(new Date(ts));
}

/** „heute“, „morgen“, „in 3 Tagen“, „in einer Woche“, „in 2 Wochen“ */
export function relDays(days) {
  if (days < 0) return days === -1 ? 'gestern' : `vor ${-days} Tagen`;
  if (days === 0) return 'heute';
  if (days === 1) return 'morgen';
  if (days === 7) return 'in einer Woche';
  if (days % 7 === 0 && days <= 35) return `in ${days / 7} Wochen`;
  return `in ${days} Tagen`;
}
