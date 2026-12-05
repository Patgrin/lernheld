// Prüfungsvorbereitung und Hinweise in der App (ohne Push). Alles wird aus Terminen und Aufgaben
// berechnet – wiederholtes Öffnen erzeugt keine Kopien.
import { diffDays, prepStart, relDays, addDays } from './dates.js';
import { KIND_LABEL } from './points.js';

export function leadOf(exam, defaultLead) { return exam.lead_days ?? defaultLead; }

/** Termine, deren Vorbereitung läuft (Lernbeginn erreicht, Termin noch nicht vorbei), nach Datum sortiert */
export function activePreparations(exams, today, defaultLead) {
  return exams
    .filter((e) => e.status === 'planned' && e.exam_date >= today && prepStart(e.exam_date, leadOf(e, defaultLead)) <= today)
    .sort((a, b) => a.exam_date.localeCompare(b.exam_date) || (a.exam_time ?? '').localeCompare(b.exam_time ?? ''))
    .map((e) => ({ exam: e, daysLeft: diffDays(e.exam_date, today), prepFrom: prepStart(e.exam_date, leadOf(e, defaultLead)) }));
}

export function upcomingExams(exams, today) {
  return exams.filter((e) => e.exam_date >= today).sort((a, b) => a.exam_date.localeCompare(b.exam_date));
}

export function openTasksOn(tasks, day) {
  return tasks.filter((t) => t.due_date === day && !t.done_at && !t.hidden);
}

export function examLabel(exam, subject) {
  const code = subject?.code ?? '';
  const kind = KIND_LABEL[exam.kind] ?? exam.kind;
  const t = exam.title && exam.title !== kind ? exam.title : kind;
  return `${code} ${t}`.trim();
}

export function prepPrompt(exam, subject, daysLeft) {
  const label = examLabel(exam, subject);
  if (daysLeft === 0) return `Heute ist dein ${label}. Viel Erfolg!`;
  if (daysLeft === 1) return `Morgen ist dein ${label}. Eine kurze Wiederholung reicht.`;
  return `Dein ${label} ist ${relDays(daysLeft)}. Starte heute mit einer kurzen Lerneinheit.`;
}

/**
 * Hinweise für die Startseite. Jeder Hinweis hat einen stabilen Schlüssel, damit „Ausblenden“
 * lokal gemerkt werden kann. Erledigte Aufgaben erscheinen nicht.
 */
export function reminders({ exams, tasks, subjects, today, defaultLead, dayBefore = true }) {
  const subj = (id) => subjects.find((s) => s.id === id);
  const out = [];
  for (const p of activePreparations(exams, today, defaultLead)) {
    const s = subj(p.exam.subject_id);
    if (p.prepFrom === today || (p.exam.created_on === today && p.prepFrom < today)) {
      out.push({ key: `prep:${p.exam.id}:${today}`, type: 'prep_start', exam: p.exam, text: `Heute beginnt die Vorbereitung: ${prepPrompt(p.exam, s, p.daysLeft)}` });
    }
    if (dayBefore && p.daysLeft === 1) {
      out.push({ key: `daybefore:${p.exam.id}`, type: 'day_before', exam: p.exam, text: prepPrompt(p.exam, s, 1) });
    }
    for (const t of openTasksOn(tasks.filter((x) => x.exam_id === p.exam.id), today)) {
      out.push({ key: `task:${t.id}`, type: 'task', exam: p.exam, task: t, text: `${t.title} (${t.minutes} min) für ${examLabel(p.exam, s)}` });
    }
  }
  return out;
}

/** Aufgaben eines Tages über alle Termine – zeigt Überschneidungen */
export function dayAgenda(exams, tasks, day) {
  const byId = Object.fromEntries(exams.map((e) => [e.id, e]));
  return openTasksOn(tasks, day).filter((t) => byId[t.exam_id]?.status === 'planned')
    .map((t) => ({ task: t, exam: byId[t.exam_id] }))
    .sort((a, b) => a.exam.exam_date.localeCompare(b.exam.exam_date));
}

export function nextDays(today, n) { return Array.from({ length: n }, (_, i) => addDays(today, i)); }
