// Kinderansicht: Start/Timer, Termine, Verlauf, Leistungen, Konto.
import { h, action, go, query, toast, showError, confirmDialog, modal, field, select, empty, badge, promptDialog } from '../ui.js';
import { call, rows, sb, serverNow } from '../api.js';
import { kvGet, kvSet } from '../store.js';
import { getActive, startSession, sessionEvent, onSessionChange, flush, refreshFromServer, syncErrors, clearSyncErrors, pendingOps, dropLocal } from '../session.js';
import { activeSeconds, currentStretch } from '../lib/timer.js';
import { todayISO, fmtDate, fmtDateTime, relDays, diffDays, prepStart, weekStart, addDays, weekdayLong } from '../lib/dates.js';
import { clock, duration, euro, fmtPoints, KIND_LABEL, gradePoints, level as levelOf, LEDGER_LABEL } from '../lib/points.js';
import { activePreparations, reminders, dayAgenda, examLabel, prepPrompt, leadOf, nextDays } from '../lib/plan.js';
import { state, subjectById, subjectChip, statusBadge, flagBadges, pointsLine, photoStrip, sessionSummary, achievementTitle, ruleExplanation, installHelp } from './common.js';
import { proofEditor } from './proofs.js';
import { uploadAll, localPhotos } from '../photos.js';

const me = () => state.me.user_id;
const fam = () => state.family;

async function cached(key, fn) {
  try { const v = await fn(); await kvSet(`cache:${me()}:${key}`, v); return v; }
  catch (e) { if (!e.network) throw e; const v = await kvGet(`cache:${me()}:${key}`); if (v === undefined) throw e; return v; }
}

async function loadPlanning() {
  return cached('planning', async () => {
    const [exams, tasks] = await Promise.all([
      rows(sb.from('exams').select('*').order('exam_date')),
      rows(sb.from('exam_tasks').select('*').eq('hidden', false).order('due_date')),
    ]);
    return { exams, tasks };
  });
}

// ---------------------------------------------------------------------------
// Startseite
// ---------------------------------------------------------------------------
export async function childHome(view) {
  const q = query();
  const today = todayISO(serverNow());
  const [ov, plan, open] = await Promise.all([
    cached('overview', () => call('child_overview', { p_child: me() })),
    loadPlanning(),
    cached('open', () => rows(sb.from('sessions').select('id,status,goal,subject_id,learn_date,review_note').in('status', ['draft', 'query']).order('created_at', { ascending: false }))),
  ]);
  const dismissed = (await kvGet(`dismissed:${me()}`)) ?? {};
  const lv = levelOf(ov.lifetime_points, ov.level_points);

  const timer = h('div');
  const cleanupTimer = await timerCard(timer, plan, q);

  const rem = reminders({ exams: plan.exams, tasks: plan.tasks, subjects: state.subjects, today, defaultLead: fam().default_lead_days })
    .filter((r) => !dismissed[r.key]);
  const preps = activePreparations(plan.exams, today, fam().default_lead_days);
  const errs = await syncErrors();
  const pend = await pendingOps();

  view.replaceChildren(
    h('section', { class: 'hero card' },
      h('div', { class: 'hero-top' },
        h('div', null, h('div', { class: 'hello' }, `Hallo ${state.me.display_name}!`),
          h('div', { class: 'level' }, h('span', { class: 'lvl-badge' }, `Level ${lv.level}`),
            h('div', { class: 'bar' }, h('i', { style: { width: `${(lv.progress / lv.of) * 100}%` } })),
            h('small', null, `${fmtPoints(lv.of - lv.progress)} Punkte bis Level ${lv.level + 1}`))),
        h('a', { class: 'wallet', href: '#/konto' },
          h('div', { class: 'big' }, fmtPoints(ov.available)), h('div', null, 'Punkte verfügbar'), h('div', { class: 'euro' }, euro(ov.available)))),
      h('div', { class: 'hero-sub' },
        ov.reserved ? h('span', null, `🔒 ${fmtPoints(ov.reserved)} für Auszahlung reserviert`) : null,
        ov.pending_seconds || ov.pending_grade_points ? h('span', null, `⏳ vorgemerkt: ${[ov.pending_seconds ? `${duration(ov.pending_seconds)} Lernzeit` : '', ov.pending_grade_points ? `${fmtPoints(ov.pending_grade_points)} Notenpunkte` : ''].filter(Boolean).join(' + ')} (wartet auf Freigabe)`) : null,
        h('span', null, `⏱️ Noch ${duration(ov.seconds_to_next_block)} bestätigte Lernzeit bis zu den nächsten ${ov.points_per_block} Punkten`))),
    errs.length ? h('div', { class: 'card warn' }, h('b', null, 'Synchronisierung: '), errs.map((e) => h('div', null, e.message)),
      action('Verstanden', async () => { await clearSyncErrors(); go('#/'); }, 'btn ghost small')) : null,
    pend ? h('div', { class: 'card info' }, `📡 ${pend} Aktion(en) warten auf Verbindung. Offline erfasste Zeiten werden beim Übertragen zur Prüfung markiert.`,
      action('Jetzt senden', async () => { await flush(); go('#/'); }, 'btn ghost small')) : null,
    ov.open_queries ? h('a', { class: 'card alert', href: '#/verlauf?f=query' }, `💬 ${ov.open_queries} Rückfrage(n) von deinen Eltern – bitte ansehen`) : null,
    open.filter((s) => s.status === 'draft').length ? h('a', { class: 'card info', href: '#/verlauf?f=draft' }, `📝 ${open.filter((s) => s.status === 'draft').length} Entwurf/Entwürfe noch nicht zur Freigabe gesendet`) : null,
    timer,
    rem.length ? h('section', { class: 'card' }, h('h2', null, '🔔 Für heute'),
      rem.map((r) => h('div', { class: 'reminder' },
        h('div', null, r.text),
        h('div', { class: 'row' },
          h('a', { class: 'btn primary small', href: `#/?start=1&exam=${r.exam.id}${r.task ? `&task=${r.task.id}` : ''}` }, 'Jetzt lernen'),
          h('button', { class: 'btn ghost small', onclick: async () => { dismissed[r.key] = Date.now(); await kvSet(`dismissed:${me()}`, dismissed); go('#/'); } }, 'Ausblenden'))))) : null,
    h('section', { class: 'card' }, h('h2', null, '📅 Was steht an?'),
      preps.length ? preps.map((p) => prepCard(p, plan, today)) : h('p', { class: 'muted' }, 'Gerade läuft keine Prüfungsvorbereitung. Freies Lernen geht natürlich immer!'),
      h('a', { class: 'link', href: '#/termine' }, 'Alle Termine ansehen →')),
    ov.goal ? goalCard(ov) : h('a', { class: 'card ghost-card', href: '#/konto' }, '🎯 Lege ein Sparziel fest – z. B. „30 Euro für mein Wunschspiel“'),
  );
  return cleanupTimer;
}

function prepCard(p, plan, today) {
  const s = subjectById(p.exam.subject_id);
  const todays = plan.tasks.filter((t) => t.exam_id === p.exam.id && t.due_date === today && !t.done_at);
  return h('div', { class: 'prep', style: { '--c': s?.color } },
    h('div', { class: 'prep-head' },
      h('div', { class: 'count' }, h('b', null, p.daysLeft), h('small', null, p.daysLeft === 1 ? 'Tag' : 'Tage')),
      h('div', null, h('a', { href: `#/termin/${p.exam.id}` }, h('b', null, examLabel(p.exam, s))),
        h('div', { class: 'muted' }, `${fmtDate(p.exam.exam_date)} · ${relDays(p.daysLeft)}`),
        h('div', null, prepPrompt(p.exam, s, p.daysLeft)))),
    todays.length ? h('ul', { class: 'tasks' }, todays.map((t) => h('li', null, `${t.title} · ${t.minutes} min `,
      h('a', { class: 'btn primary small', href: `#/?start=1&exam=${p.exam.id}&task=${t.id}` }, 'Starten')))) : null,
    !p.exam.topics ? h('small', { class: 'hint' }, '📌 Lernstoff ergänzen – frag deine Eltern oder schau ins Heft.') : h('small', { class: 'hint' }, `Lernstoff: ${p.exam.topics}`));
}

function goalCard(ov) {
  const target = ov.goal.target_cents;
  const pct = Math.min(100, (ov.balance / target) * 100);
  return h('a', { class: 'card goal', href: '#/konto' },
    h('div', { class: 'row between' }, h('b', null, `🎯 ${ov.goal.name}`), h('span', null, `${euro(ov.balance)} von ${euro(target)}`)),
    h('div', { class: 'bar big' }, h('i', { style: { width: `${pct}%` } })),
    h('small', { class: 'muted' }, ov.balance >= target ? 'Geschafft! Du kannst eine Auszahlung anfragen.' : `Noch ${euro(target - ov.balance)}`));
}

// ---------------------------------------------------------------------------
// Timer
// ---------------------------------------------------------------------------
async function timerCard(box, plan, q) {
  let tick = null;
  let hintShownFor = null;
  const render = async () => {
    clearInterval(tick);
    const a = await getActive();
    if (a && a.conflict) {
      box.replaceChildren(h('section', { class: 'card warn' }, h('b', null, 'Diese offline gestartete Einheit konnte nicht übertragen werden: '), a.conflict,
        h('p', null, `Gemessen: ${duration(activeSeconds(a.events, serverNow()))}. Bitte gib Bescheid – deine Eltern können die Zeit nachtragen.`),
        action('Ausblenden', async () => { await dropLocal(); }, 'btn ghost')));
      return;
    }
    if (a && (a.status === 'running' || a.status === 'paused')) {
      const s = subjectById(a.subject_id);
      const clk = h('div', { class: 'clock' }, clock(activeSeconds(a.events, serverNow())));
      const hint = h('div');
      const upd = () => {
        clk.textContent = clock(activeSeconds(a.events, serverNow()));
        const stretch = currentStretch(a.events, serverNow());
        const lim = fam().pause_hint_minutes * 60;
        if (a.status === 'running' && stretch >= lim && hintShownFor !== a.events.at(-1).id) {
          hint.replaceChildren(h('div', { class: 'pause-hint' }, `☕ Du lernst schon ${Math.floor(stretch / 60)} Minuten am Stück. Eine kurze Pause tut gut!`,
            h('button', { class: 'mini', onclick: () => { hintShownFor = a.events.at(-1).id; hint.replaceChildren(); } }, 'Weiterlernen')));
        }
      };
      tick = setInterval(upd, 1000); upd();
      const btns = a.status === 'running'
        ? [action('⏸ Pause', () => sessionEvent('pause'), 'btn secondary huge')]
        : [action('▶ Weiterlernen', () => sessionEvent('resume'), 'btn primary huge')];
      box.replaceChildren(h('section', { class: `card timer ${a.status}`, style: { '--c': s?.color } },
        h('div', { class: 'timer-head' }, subjectChip(a.subject_id), ' ', h('b', null, a.goal)),
        clk,
        h('div', { class: 'muted center' }, a.status === 'paused' ? 'Pause – zählt nicht als Lernzeit' : 'Lernzeit läuft – auch bei gesperrtem Bildschirm'),
        !a.synced ? h('div', { class: 'center' }, badge(navigator.onLine ? 'wird übertragen …' : 'offline – noch nicht übertragen', 'flag')) : null,
        hint,
        h('div', { class: 'row center wrap' }, ...btns,
          action('⏹ Stoppe Lernzeit', async () => {
            const r = await sessionEvent('stop');
            go(`#/einheit/${r.id}`);
          }, 'btn danger huge'))));
      return;
    }
    box.replaceChildren(startArea(plan, q));
  };
  const off = onSessionChange(render);
  await render();
  if (navigator.onLine) refreshFromServer().catch(() => {});
  return () => { off(); clearInterval(tick); };
}

function startArea(plan, q) {
  const today = todayISO(serverNow());
  const wrap = h('section', { class: 'card start' });
  const open = (prefill = {}) => {
    const subjects = state.subjects.filter((s) => !s.archived);
    const upcoming = plan.exams.filter((e) => e.status === 'planned' && e.exam_date >= today);
    let subject = prefill.subject ?? null;
    const examSel = select([['', '– freies Lernen –'], ...upcoming.map((e) => [e.id, `${examLabel(e, subjectById(e.subject_id))} (${fmtDate(e.exam_date, { year: false })})`])], prefill.exam ?? '');
    const taskSel = h('select');
    const goal = h('input', { placeholder: 'z. B. Brüche üben, Referat vorbereiten', maxlength: 120, value: prefill.goal ?? '' });
    const chips = h('div', { class: 'chips' });
    const renderChips = () => chips.replaceChildren(...subjects.map((s) => h('button', {
      type: 'button', class: `subj ${subject === s.id ? 'on' : ''}`, style: { '--c': s.color },
      onclick: () => { subject = s.id; renderChips(); },
    }, h('b', null, s.code), h('small', null, s.name))));
    const fillTasks = () => {
      const ts = plan.tasks.filter((t) => t.exam_id === examSel.value && !t.done_at && t.due_date >= today);
      taskSel.replaceChildren(h('option', { value: '' }, '– keine bestimmte Aufgabe –'),
        ...ts.map((t) => h('option', { value: t.id, selected: t.id === prefill.task }, `${fmtDate(t.due_date, { year: false })}: ${t.title} (${t.minutes} min)`)));
      taskSel.closest?.('.field')?.classList.toggle('hidden', !examSel.value);
      const ex = plan.exams.find((e) => e.id === examSel.value);
      if (ex && !subject) { subject = ex.subject_id; renderChips(); }
      if (ex && !goal.value) goal.value = `${examLabel(ex, subjectById(ex.subject_id))} vorbereiten`;
    };
    examSel.addEventListener('change', () => { prefill.task = null; if (examSel.value) { subject = plan.exams.find((e) => e.id === examSel.value)?.subject_id ?? subject; renderChips(); } fillTasks(); });
    taskSel.addEventListener('change', () => {
      const t = plan.tasks.find((x) => x.id === taskSel.value);
      if (t) goal.value = t.title;
    });
    renderChips();
    const taskField = field('Lernaufgabe (optional)', taskSel);
    wrap.replaceChildren(
      h('h2', null, 'Neue Lerneinheit'),
      h('div', { class: 'lbl' }, 'Fach'), chips,
      field('Lernziel', goal),
      field('Für einen Termin? (optional)', examSel),
      taskField,
      h('div', { class: 'row center' },
        h('button', { class: 'btn ghost', onclick: () => go('#/') }, 'Abbrechen'),
        action('▶ Starte Lernzeit', async () => {
          if (!subject) throw new Error('Bitte ein Fach wählen.');
          if (goal.value.trim().length < 2) { goal.focus(); throw new Error('Bitte ein kurzes Lernziel eingeben.'); }
          await startSession({ subject_id: subject, goal: goal.value.trim(), exam_id: examSel.value || null, task_id: taskSel.value || null });
          history.replaceState(null, '', '#/');
        }, 'btn primary huge')));
    fillTasks();
    if (prefill.task) { const t = plan.tasks.find((x) => x.id === prefill.task); if (t) goal.value = t.title; }
    goal.focus();
  };
  if (q.get('start')) {
    const ex = plan.exams.find((e) => e.id === q.get('exam'));
    open({ exam: q.get('exam') ?? '', task: q.get('task'), subject: ex?.subject_id ?? null });
  } else {
    wrap.append(h('button', { class: 'btn start-btn', onclick: () => open() }, h('span', { class: 'play' }, '▶'), 'Starte Lernzeit'));
  }
  return wrap;
}

// ---------------------------------------------------------------------------
// Lerneinheit: Zusammenfassung, Nachweise, Einreichen
// ---------------------------------------------------------------------------
export async function childSession(view, { id }) {
  let s = null;
  try { s = (await rows(sb.from('sessions').select('*').eq('id', id)))[0] ?? null; }
  catch (e) { if (!e.network) throw e; }
  const local = await getActive();
  if (!s) {
    if (local?.id === id) {
      const secs = activeSeconds(local.events, serverNow());
      view.replaceChildren(h('section', { class: 'card' }, h('h2', null, 'Lerneinheit beendet'),
        subjectChip(local.subject_id), ' ', h('b', null, local.goal),
        h('div', { class: 'clock small' }, clock(secs)),
        h('p', { class: 'info' }, 'Diese Einheit ist noch nicht beim Server angekommen (keine Verbindung). Sie ist auf diesem Gerät gespeichert und wird automatisch übertragen. Danach kannst du Fotos hinzufügen und sie einreichen.'),
        action('Erneut versuchen', async () => { await flush(); go(`#/einheit/${id}`); }, 'btn primary')));
      return;
    }
    view.replaceChildren(empty('Lerneinheit nicht gefunden.'));
    return;
  }
  if (['running', 'paused'].includes(s.status)) { go('#/'); return; }
  const photos = await rows(sb.from('photos').select('*').eq('session_id', id).is('deleted_at', null).order('created_at'));
  const editable = ['draft', 'query'].includes(s.status);
  const subj = subjectById(s.subject_id);

  if (!editable) {
    view.replaceChildren(h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', null, 'Lerneinheit'), statusBadge(s.status)),
      sessionSummary(s), h('div', null, flagBadges(s.flags)),
      s.note ? h('p', null, h('i', null, '„', s.note, '“')) : null,
      s.no_photo ? h('p', { class: 'muted' }, 'Ohne Foto – persönlich bestätigt: ', s.no_photo_desc) : null,
      photoStrip(photos, { compareHint: false }),
      s.status === 'approved' ? h('p', { class: 'ok' }, `✅ Freigegeben: ${duration(s.confirmed_seconds)} bestätigt${s.points_awarded ? ` – dadurch ${fmtPoints(s.points_awarded)} neue Punkte` : ' – die Zeit wurde deinem Restzeit-Konto gutgeschrieben'}.`) : null,
      s.status === 'submitted' ? h('p', { class: 'info' }, '⏳ Wartet auf Freigabe. Punkte sind vorgemerkt, aber noch nicht auszahlbar.') : null,
      s.status === 'rejected' ? h('p', { class: 'alert' }, '❌ Abgelehnt: ', s.review_note) : null,
      h('a', { class: 'link', href: '#/verlauf' }, '← Zum Verlauf')));
    return;
  }

  const plan = await loadPlanning();
  const goal = h('input', { value: s.goal, maxlength: 120 });
  const note = h('textarea', { rows: 2, maxlength: 500, placeholder: 'Ein kurzer Satz reicht (optional)' }, s.note ?? '');
  const noPhoto = h('input', { type: 'checkbox', checked: s.no_photo });
  const noPhotoDesc = h('textarea', { rows: 2, maxlength: 300, placeholder: 'Was hast du gemacht? z. B. „Vokabeln mündlich mit Papa geübt“' }, s.no_photo_desc ?? '');
  const descField = field('Beschreibung für deine Eltern', noPhotoDesc);
  const syncNoPhoto = () => descField.classList.toggle('hidden', !noPhoto.checked);
  noPhoto.addEventListener('change', syncNoPhoto);
  const today = todayISO(serverNow());
  const examSel = select([['', '– kein Termin –'], ...plan.exams.filter((e) => e.exam_date >= addDays(today, -30) || e.id === s.exam_id).map((e) => [e.id, `${examLabel(e, subjectById(e.subject_id))} (${fmtDate(e.exam_date, { year: false })})`])], s.exam_id ?? '');
  const taskSel = h('select');
  const fillTasks = () => taskSel.replaceChildren(h('option', { value: '' }, '– keine Aufgabe –'),
    ...plan.tasks.filter((t) => t.exam_id === examSel.value && (!t.done_at || t.id === s.task_id)).map((t) => h('option', { value: t.id, selected: t.id === s.task_id }, `${fmtDate(t.due_date, { year: false })}: ${t.title}`)));
  examSel.addEventListener('change', fillTasks); fillTasks();
  const proofs = proofEditor({ targetType: 'session', targetId: id, serverPhotos: photos, editable: true });
  const save = () => call('session_update', { p_session: id, p_subject: s.subject_id, p_goal: goal.value.trim() || s.goal, p_exam: examSel.value || null,
    p_task: taskSel.value || null, p_note: note.value, p_no_photo: noPhoto.checked, p_no_photo_desc: noPhotoDesc.value });
  const progress = h('div', { class: 'muted' });

  view.replaceChildren(h('section', { class: 'card summary', style: { '--c': subj?.color } },
    h('div', { class: 'row between' }, h('h2', null, s.status === 'query' ? 'Rückfrage beantworten' : 'Geschafft! 🎉'), statusBadge(s.status)),
    s.status === 'query' ? h('div', { class: 'alert' }, '💬 Rückfrage: ', h('b', null, s.review_note)) : null,
    h('div', { class: 'summary-box' },
      h('div', null, h('small', null, 'Fach'), h('b', null, subj?.name ?? '')),
      h('div', null, h('small', null, 'Aktive Lernzeit'), h('b', { class: 'big' }, duration(s.measured_seconds))),
      h('div', null, h('small', null, 'Tag'), h('b', null, fmtDate(s.learn_date)))),
    h('div', null, flagBadges(s.flags)),
    field('Thema / Lernziel', goal),
    field('Termin', examSel), field('Lernaufgabe', taskSel),
    h('h3', null, 'Nachweis'),
    h('p', { class: 'muted' }, 'Fotografiere deine bearbeiteten Zettel oder Ergebnisse (max. 5).'),
    proofs,
    h('label', { class: 'check' }, noPhoto, ' Ohne Foto – bitte persönlich bestätigen ', h('small', null, '(mündlich, Lesen, Abfragen, digital)')),
    descField,
    field('Was hast du heute gelernt?', note),
    progress,
    h('div', { class: 'row wrap end' },
      s.status === 'draft' && !s.submitted_at ? action('Verwerfen', async () => {
        if (!(await confirmDialog('Diese Lerneinheit wirklich verwerfen? Sie wird nicht eingereicht.', { ok: 'Verwerfen', danger: true }))) return;
        await call('session_discard', { p_session: id }); toast('Verworfen'); go('#/');
      }, 'btn ghost') : null,
      action('Entwurf speichern', async () => { await save(); toast('Gespeichert'); }, 'btn secondary'),
      action('📤 Zur Freigabe senden', async () => {
        await save();
        const pending = await localPhotos(id);
        if (pending.length) {
          progress.textContent = 'Fotos werden hochgeladen …';
          try { await uploadAll({ targetType: 'session', targetId: id, familyId: s.family_id, childId: s.child_id, onProgress: () => proofs.refresh() }); }
          finally { progress.textContent = ''; proofs.refresh(); }
        }
        await call('session_submit', { p_session: id });
        toast('Eingereicht! Deine Eltern sehen sich das an.', 'ok');
        go('#/');
      }, 'btn primary big'))));
  syncNoPhoto();
}

// ---------------------------------------------------------------------------
// Verlauf
// ---------------------------------------------------------------------------
export async function childHistory(view) {
  const f = query().get('f') ?? 'all';
  const today = todayISO(serverNow());
  const ws = weekStart(today);
  const [sessions, days] = await Promise.all([
    rows(sb.from('sessions').select('*, photos(id,deleted_at)').neq('status', 'discarded').order('created_at', { ascending: false }).limit(200)),
    call('learning_by_day', { p_child: me(), p_from: ws, p_to: addDays(ws, 6) }),
  ]);
  const list = sessions.filter((s) => f === 'all' || s.status === f);
  const byDay = Object.fromEntries(days.map((d) => [d.day, d]));
  const max = Math.max(1200, ...days.map((d) => d.confirmed_seconds + d.pending_seconds));
  const filters = [['all', 'Alle'], ['draft', 'Entwürfe'], ['query', 'Rückfragen'], ['submitted', 'Eingereicht'], ['approved', 'Freigegeben'], ['rejected', 'Abgelehnt']];
  view.replaceChildren(
    h('section', { class: 'card' }, h('h2', null, 'Diese Woche'),
      h('div', { class: 'week' }, nextDays(ws, 7).map((d) => {
        const x = byDay[d] ?? { confirmed_seconds: 0, pending_seconds: 0 };
        return h('div', { class: `wday ${d === today ? 'today' : ''}` },
          h('div', { class: 'wbar' }, h('i', { class: 'ok', style: { height: `${(x.confirmed_seconds / max) * 100}%` } }), h('i', { class: 'pend', style: { height: `${(x.pending_seconds / max) * 100}%` } })),
          h('small', null, weekdayLong(d).slice(0, 2)), h('small', { class: 'muted' }, x.confirmed_seconds + x.pending_seconds ? duration(x.confirmed_seconds + x.pending_seconds) : ''));
      })),
      h('small', { class: 'muted' }, '■ bestätigt  ■ noch ungeprüft. Freie Tage sind völlig in Ordnung – hier geht nichts verloren.')),
    h('div', { class: 'chips filter' }, filters.map(([k, l]) => h('a', { class: `chip-btn ${f === k ? 'on' : ''}`, href: `#/verlauf?f=${k}` }, l))),
    list.length ? h('div', { class: 'list' }, list.map((s) => h('a', { class: 'item', href: `#/einheit/${s.id}` },
      h('div', { class: 'grow' }, sessionSummary(s), s.status === 'query' ? h('div', { class: 'alert small' }, '💬 ', s.review_note) : null),
      h('div', { class: 'right' }, statusBadge(s.status),
        h('small', { class: 'muted' }, `📷 ${(s.photos ?? []).filter((p) => !p.deleted_at).length}`),
        s.points_awarded ? h('small', null, `+${fmtPoints(s.points_awarded)}`) : null)))) : empty('Noch keine Einträge.'),
  );
}

// ---------------------------------------------------------------------------
// Termine / Prüfungskalender
// ---------------------------------------------------------------------------
export async function calendarView(view, { parent = false, childId = null } = {}) {
  const today = todayISO(serverNow());
  let q1 = sb.from('exams').select('*').order('exam_date');
  let q2 = sb.from('exam_tasks').select('*').eq('hidden', false).gte('due_date', today).order('due_date');
  if (childId) { q1 = q1.eq('child_id', childId); q2 = q2.eq('child_id', childId); }
  const [exams, tasks] = await Promise.all([rows(q1), rows(q2)]);
  const upcoming = exams.filter((e) => e.exam_date >= today);
  const past = exams.filter((e) => e.exam_date < today).reverse();
  const days = nextDays(today, 14).map((d) => ({ d, items: dayAgenda(exams, tasks, d) })).filter((x) => x.items.length);
  const lead = fam().default_lead_days;
  const examRow = (e) => {
    const s = subjectById(e.subject_id);
    const dl = diffDays(e.exam_date, today);
    const ps = prepStart(e.exam_date, leadOf(e, lead));
    return h('a', { class: `item exam ${e.status}`, href: `#/termin/${e.id}`, style: { '--c': s?.color } },
      h('div', { class: 'count' }, h('b', null, dl >= 0 ? dl : '✓'), h('small', null, dl >= 0 ? (dl === 1 ? 'Tag' : 'Tage') : '')),
      h('div', { class: 'grow' }, h('b', null, examLabel(e, s)), e.status === 'cancelled' ? badge('Abgesagt', 'st-rejected') : null,
        h('div', { class: 'muted' }, `${fmtDate(e.exam_date)}${e.exam_time ? ' · ' + e.exam_time.slice(0, 5) : ''} · ${dl >= 0 ? relDays(dl) : 'vorbei'}`),
        e.exam_date >= today ? h('small', null, ps <= today ? `Vorbereitung läuft seit ${fmtDate(ps, { year: false })}` : `Lernbeginn: ${fmtDate(ps)} (${leadOf(e, lead)} Tage Vorlauf)`) : null,
        !e.topics ? h('small', { class: 'hint' }, ' · Lernstoff ergänzen') : null));
  };
  view.replaceChildren(
    parent ? null : h('h1', null, 'Termine'),
    fam().exams_updated_at ? h('p', { class: 'muted small' }, `Termine zuletzt aktualisiert: ${fmtDateTime(fam().exams_updated_at)} – Quelle: ${fam().exams_update_source ?? 'manuell'}`) : null,
    days.length ? h('section', { class: 'card' }, h('h2', null, 'Lernplan – nächste 14 Tage'),
      days.map(({ d, items }) => h('div', { class: 'agenda-day' },
        h('div', { class: `agenda-date ${d === today ? 'today' : ''}` }, d === today ? 'Heute' : fmtDate(d, { year: false })),
        h('div', { class: 'grow' }, items.length > 1 ? h('small', { class: 'hint' }, `${items.length} Aufgaben an diesem Tag – bei Bedarf eine verschieben`) : null,
          items.map(({ task, exam }) => h('div', { class: 'agenda-item', style: { '--c': subjectById(exam.subject_id)?.color } },
            subjectChip(exam.subject_id), ` ${task.title} · ${task.minutes} min `,
            !parent && d === today ? h('a', { class: 'btn primary small', href: `#/?start=1&exam=${exam.id}&task=${task.id}` }, 'Starten') : null,
            h('a', { class: 'link small', href: `#/termin/${exam.id}` }, 'bearbeiten'))))))) : null,
    h('section', null, h('h2', null, 'Kommende Prüfungen'), upcoming.length ? h('div', { class: 'list' }, upcoming.map(examRow)) : empty('Keine kommenden Termine.')),
    past.length ? h('details', { class: 'card' }, h('summary', null, `Vergangene Termine (${past.length})`), h('div', { class: 'list' }, past.map(examRow))) : null,
  );
}

/** Termin-Übersicht (Kind und Eltern): Aufgaben, Vorbereitungszeit, Fotos, Ergebnis */
export async function examPage(view, { id }, { parent = false, onEdit } = {}) {
  const ov = await call('exam_overview', { p_exam: id });
  const e = ov.exam;
  const s = subjectById(e.subject_id);
  const today = todayISO(serverNow());
  const dl = diffDays(e.exam_date, today);
  const lead = leadOf(e, fam().default_lead_days);
  const tasks = ov.tasks.filter((t) => !t.hidden);
  const reload = () => examPage(view, { id }, { parent, onEdit });

  const editTask = async (t) => {
    const r = await modal((close) => {
      const date = h('input', { type: 'date', value: t?.due_date ?? today, min: today, max: e.exam_date });
      const title = h('input', { value: t?.title ?? '', maxlength: 80, placeholder: 'z. B. Kapitel 3 wiederholen' });
      const minutes = h('input', { type: 'number', min: 5, max: 240, step: 5, value: t?.minutes ?? 20 });
      return h('div', null, h('h3', null, t ? 'Aufgabe ändern' : 'Aufgabe hinzufügen'),
        field('Tag', date), field('Was?', title), field('Minuten (Vorschlag)', minutes, 'Längeres Lernen wird trotzdem vollständig vergütet.'),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
          h('button', { class: 'btn primary', onclick: () => close({ date: date.value, title: title.value, minutes: +minutes.value }) }, 'Speichern')));
    });
    if (!r) return;
    if (!r.title.trim()) { toast('Bitte beschreiben, was zu tun ist.', 'error'); return; }
    await call('upsert_task', { p_id: t?.id ?? null, p_exam: id, p_due: r.date, p_title: r.title, p_minutes: r.minutes }).catch(showError);
    reload();
  };

  view.replaceChildren(
    h('section', { class: 'card', style: { '--c': s?.color } },
      h('div', { class: 'row between' }, h('h2', null, examLabel(e, s)), e.status === 'cancelled' ? badge('Abgesagt', 'st-rejected') : statusBadge('planned')),
      h('div', { class: 'muted' }, `${s?.name ?? ''} · ${KIND_LABEL[e.kind]}`),
      h('p', null, h('b', null, fmtDate(e.exam_date)), e.exam_time ? ` um ${e.exam_time.slice(0, 5)}` : '', ` · ${dl >= 0 ? relDays(dl) : 'vorbei'}`),
      h('p', null, `Lernbeginn: ${fmtDate(prepStart(e.exam_date, lead))} (${lead} Tage Vorlauf)`),
      e.topics ? h('p', null, h('b', null, 'Lernstoff: '), e.topics) : h('p', { class: 'hint' }, '📌 Lernstoff ergänzen', parent ? '' : ' – frag deine Eltern.'),
      h('div', { class: 'stats' },
        h('div', null, h('small', null, 'Bestätigte Vorbereitung'), h('b', null, duration(ov.confirmed_seconds))),
        h('div', null, h('small', null, 'Noch ungeprüft'), h('b', null, duration(ov.pending_seconds)))),
      h('div', { class: 'row wrap' },
        !parent && e.status === 'planned' && dl >= 0 ? h('a', { class: 'btn primary', href: `#/?start=1&exam=${id}` }, '▶ Jetzt dafür lernen') : null,
        !parent && !ov.achievement && dl <= 0 ? h('a', { class: 'btn secondary', href: `#/leistung/neu?exam=${id}` }, '📝 Ergebnis eintragen') : null,
        parent && onEdit ? h('button', { class: 'btn secondary', onclick: () => onEdit(e) }, '✏️ Termin bearbeiten') : null)),
    h('section', { class: 'card' }, h('h2', null, 'Lernaufgaben'),
      h('p', { class: 'muted small' }, 'Vorschläge – Themen, Dauer und Tage dürfen angepasst werden. Abhaken allein bringt keine Punkte; Punkte gibt es für bestätigte Lernzeit.'),
      tasks.length ? h('ul', { class: 'tasklist' }, tasks.map((t) => h('li', { class: t.done_at ? 'done' : '' },
        h('input', { type: 'checkbox', checked: !!t.done_at, title: 'Erledigt', onchange: async (ev) => { await call('set_task_done', { p_id: t.id, p_done: ev.target.checked }).catch(showError); reload(); } }),
        h('div', { class: 'grow' }, h('b', null, t.title), h('small', { class: 'muted' }, ` ${fmtDate(t.due_date)} · ${t.minutes} min`),
          t.done_session_id ? h('small', { class: 'ok' }, ' · mit Lerneinheit erledigt') : null),
        !t.done_at && t.due_date >= today ? h('span', { class: 'row' },
          !parent && t.due_date === today ? h('a', { class: 'btn primary small', href: `#/?start=1&exam=${id}&task=${t.id}` }, 'Starten') : null,
          h('button', { class: 'mini', onclick: () => editTask(t) }, '✏️'),
          h('button', { class: 'mini', onclick: async () => { await call('delete_task', { p_id: t.id }).catch(showError); reload(); } }, '🗑')) : null))) : empty('Keine Aufgaben geplant.'),
      e.status === 'planned' && dl > 0 ? h('button', { class: 'btn ghost', onclick: () => editTask(null) }, '+ Aufgabe hinzufügen') : null),
    h('section', { class: 'card' }, h('h2', null, `Lerneinheiten (${ov.sessions.length})`),
      ov.sessions.length ? h('div', { class: 'list' }, ov.sessions.map((x) => h(parent ? 'div' : 'a', { class: 'item', href: parent ? undefined : `#/einheit/${x.id}` },
        h('div', { class: 'grow' }, sessionSummary(x)), statusBadge(x.status)))) : empty('Noch keine Lerneinheiten für diesen Termin.'),
      ov.photos.length ? h('div', null, h('h3', null, 'Fotodokumentation'), photoStrip(ov.photos, { compareHint: parent })) : null),
    ov.achievement ? h('section', { class: 'card' }, h('h2', null, 'Ergebnis'),
      h('div', { class: 'row between' }, h('span', null, ov.achievement.ungraded ? 'unbenotet' : `Note ${ov.achievement.grade}`), statusBadge(ov.achievement.status)),
      ov.achievement.points_awarded != null ? pointsLine(ov.achievement.points_awarded) : null) : null,
  );
}

// ---------------------------------------------------------------------------
// Schulische Leistungen
// ---------------------------------------------------------------------------
export async function childAchievements(view) {
  const list = await rows(sb.from('achievements').select('*').order('achieved_on', { ascending: false }));
  view.replaceChildren(
    h('div', { class: 'row between' }, h('h1', null, 'Leistungen'), h('a', { class: 'btn primary', href: '#/leistung/neu' }, '+ Neue Leistung')),
    h('p', { class: 'muted' }, 'Schularbeit, Test, Portfolio oder Referat mit Note und Nachweis eintragen.'),
    list.length ? h('div', { class: 'list' }, list.map((a) => h('a', { class: 'item', href: `#/leistung/${a.id}` },
      subjectChip(a.subject_id),
      h('div', { class: 'grow' }, h('b', null, achievementTitle(a)), h('div', { class: 'muted' }, fmtDate(a.achieved_on), ' · ', a.ungraded ? 'unbenotet' : `Note ${a.grade}`)),
      h('div', { class: 'right' }, statusBadge(a.status), a.points_awarded ? h('small', null, `+${fmtPoints(a.points_awarded)}`) : null)))) : empty('Noch keine Leistungen eingetragen.'));
}

export async function achievementForm(view, { id }) {
  const isNew = id === 'neu';
  const aid = isNew ? (sessionStorage.getItem('lh-new-ach') ?? crypto.randomUUID()) : id;
  if (isNew) sessionStorage.setItem('lh-new-ach', aid);
  let a = isNew ? null : (await rows(sb.from('achievements').select('*').eq('id', id)))[0];
  if (!isNew && !a) { view.replaceChildren(empty('Nicht gefunden.')); return; }
  const photos = a ? await rows(sb.from('photos').select('*').eq('achievement_id', aid).is('deleted_at', null)) : [];
  const editable = !a || ['draft', 'query'].includes(a.status);
  const plan = await loadPlanning();
  const examPre = plan.exams.find((e) => e.id === (a?.exam_id ?? query().get('exam')));

  if (!editable) {
    view.replaceChildren(h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('h2', null, achievementTitle(a)), statusBadge(a.status)),
      h('p', null, subjectChip(a.subject_id), ` ${fmtDate(a.achieved_on)} · `, a.ungraded ? 'unbenotet' : h('b', null, `Note ${a.grade}`)),
      a.proof_seen_note ? h('p', { class: 'muted' }, a.proof_seen_note) : null,
      photoStrip(photos, { compareHint: false }),
      a.status === 'approved' ? h('p', { class: 'ok' }, '✅ Freigegeben: ', pointsLine(a.points_awarded ?? 0)) : null,
      a.status === 'submitted' ? h('p', { class: 'info' }, `⏳ Wartet auf Freigabe${a.proposed_points != null ? ` – vorgemerkt: ${fmtPoints(a.proposed_points)} Punkte` : ''}.`) : null,
      a.status === 'rejected' ? h('p', { class: 'alert' }, '❌ Abgelehnt: ', a.review_note) : null,
      h('a', { class: 'link', href: '#/leistungen' }, '← Zurück')));
    return;
  }

  let kind = a?.kind ?? examPre?.kind ?? 'schularbeit';
  let grade = a?.grade != null && a.grade <= 3 ? a.grade : null;
  let ungraded = a?.ungraded ?? false;
  const subjSel = select(state.subjects.map((s) => [s.id, s.name]), a?.subject_id ?? examPre?.subject_id ?? state.subjects[0]?.id);
  const title = h('input', { value: a?.title ?? examPre?.title ?? '', maxlength: 80, placeholder: 'z. B. 2. Schularbeit' });
  const date = h('input', { type: 'date', value: a?.achieved_on ?? (examPre && examPre.exam_date <= todayISO() ? examPre.exam_date : todayISO()), max: todayISO() });
  const inPerson = h('input', { type: 'checkbox', checked: a?.proof_in_person ?? false });
  const kindBox = h('div', { class: 'chips' });
  const gradeBox = h('div', { class: 'grades' });
  const preview = h('div', { class: 'preview' });
  const renderSel = () => {
    kindBox.replaceChildren(...Object.entries(KIND_LABEL).map(([k, l]) => h('button', { type: 'button', class: `chip-btn ${kind === k ? 'on' : ''}`, onclick: () => { kind = k; if (!['portfolio', 'referat'].includes(k)) ungraded = false; renderSel(); } }, l)));
    gradeBox.replaceChildren(...[1, 2, 3].map((g) => h('button', { type: 'button', class: `grade g${g} ${grade === g && !ungraded ? 'on' : ''}`, onclick: () => { grade = g; ungraded = false; renderSel(); } }, g)),
      ['portfolio', 'referat'].includes(kind) ? h('button', { type: 'button', class: `chip-btn ${ungraded ? 'on' : ''}`, onclick: () => { ungraded = true; grade = null; renderSel(); } }, 'unbenotet') : null);
    const pts = ungraded ? null : gradePoints(state.rule, kind, grade);
    preview.replaceChildren(ungraded ? h('span', null, 'Unbenotet: Deine Eltern legen eine Belohnung fest.')
      : grade ? h('span', null, 'Bei Freigabe: ', pointsLine(pts)) : h('span', { class: 'muted' }, 'Note wählen'));
  };
  renderSel();
  const proofs = proofEditor({ targetType: 'achievement', targetId: aid, serverPhotos: photos, editable: true, allowPdf: true });
  const save = async () => {
    if (!title.value.trim()) throw new Error('Bitte einen Titel eingeben.');
    if (!ungraded && !grade) throw new Error('Bitte eine Note wählen.');
    a = await call('achievement_save', { p_id: aid, p_kind: kind, p_subject: subjSel.value, p_title: title.value, p_date: date.value,
      p_grade: ungraded ? null : grade, p_ungraded: ungraded, p_exam: examPre?.id ?? null, p_proof_in_person: inPerson.checked });
    sessionStorage.removeItem('lh-new-ach');
    return a;
  };
  view.replaceChildren(h('section', { class: 'card' },
    h('h2', null, isNew ? 'Neue Leistung' : 'Leistung bearbeiten'),
    a?.status === 'query' ? h('div', { class: 'alert' }, '💬 Rückfrage: ', h('b', null, a.review_note)) : null,
    examPre ? h('p', { class: 'info' }, `Ergebnis zum Termin: ${examLabel(examPre, subjectById(examPre.subject_id))} am ${fmtDate(examPre.exam_date)}`) : null,
    h('div', { class: 'lbl' }, 'Art'), kindBox,
    field('Fach', subjSel), field('Titel', title), field('Datum', date),
    h('div', { class: 'lbl' }, 'Note'), gradeBox, preview,
    h('h3', null, 'Nachweis'), proofs,
    h('label', { class: 'check' }, inPerson, ' Den Nachweis zeige ich meinen Eltern persönlich'),
    h('div', { class: 'row end wrap' },
      action('Speichern', async () => { await save(); toast('Gespeichert'); if (isNew) go(`#/leistung/${aid}`); }, 'btn secondary'),
      action('📤 Zur Freigabe senden', async () => {
        const saved = await save();
        if ((await localPhotos(aid)).length) await uploadAll({ targetType: 'achievement', targetId: aid, familyId: saved.family_id, childId: saved.child_id, onProgress: () => proofs.refresh() });
        await call('achievement_submit', { p_id: aid });
        toast('Eingereicht!', 'ok'); go('#/leistungen');
      }, 'btn primary big'))));
}

// ---------------------------------------------------------------------------
// Konto: Guthaben, Sparziel, Auszahlung, Abzeichen, Regeln
// ---------------------------------------------------------------------------
export async function childWallet(view) {
  const [ov, requests, ledger] = await Promise.all([
    call('child_overview', { p_child: me() }),
    rows(sb.from('payout_requests').select('*').order('requested_at', { ascending: false }).limit(20)),
    rows(sb.from('ledger').select('*').order('created_at', { ascending: false }).limit(50)),
  ]);
  const lv = levelOf(ov.lifetime_points, ov.level_points);
  const amounts = [];
  for (let p = ov.payout_min; p <= ov.available; p += ov.payout_step) amounts.push(p);
  const amountSel = select(amounts.map((p) => [String(p), `${fmtPoints(p)} Punkte = ${euro(p)}`]), String(amounts[0] ?? ''));

  const editGoal = async () => {
    const r = await modal((close) => {
      const name = h('input', { value: ov.goal?.name ?? '', maxlength: 60, placeholder: 'z. B. Wunschspiel' });
      const eur = h('input', { type: 'number', min: 1, step: 1, value: ov.goal ? ov.goal.target_cents / 100 : 30 });
      return h('div', null, h('h3', null, '🎯 Sparziel'), field('Wofür sparst du?', name), field('Betrag in Euro', eur),
        h('p', { class: 'muted small' }, 'Ein Sparziel reserviert keine Punkte – es zeigt nur deinen Fortschritt.'),
        h('div', { class: 'row end' }, ov.goal ? h('button', { class: 'btn ghost', onclick: () => close({ clear: true }) }, 'Entfernen') : null,
          h('button', { class: 'btn primary', onclick: () => close({ name: name.value.trim(), cents: Math.round(+eur.value * 100) }) }, 'Speichern')));
    });
    if (!r) return;
    try {
      if (r.clear) await call('set_savings_goal', { p_name: null, p_target_cents: null });
      else { if (!r.name || !(r.cents >= 100)) throw new Error('Bitte Name und Betrag (mind. 1 €) angeben.'); await call('set_savings_goal', { p_name: r.name, p_target_cents: r.cents }); }
      childWallet(view);
    } catch (e) { showError(e); }
  };

  view.replaceChildren(
    h('h1', null, 'Mein Konto'),
    h('section', { class: 'card balance' },
      h('div', { class: 'stats' },
        h('div', null, h('small', null, 'Verfügbar'), h('b', { class: 'big' }, fmtPoints(ov.available)), h('small', null, euro(ov.available))),
        h('div', null, h('small', null, 'Reserviert'), h('b', null, fmtPoints(ov.reserved)), h('small', null, euro(ov.reserved))),
        h('div', null, h('small', null, 'Wartet auf Freigabe'), h('b', null, duration(ov.pending_seconds)), h('small', null, ov.pending_grade_points ? `+ ${fmtPoints(ov.pending_grade_points)} Notenpunkte` : 'Lernzeit'))),
      h('p', { class: 'muted small' }, `Restzeit bis zum nächsten Punkteblock: ${duration(ov.seconds_to_next_block)} (${duration(ov.bank_seconds)} schon gesammelt).`)),
    ov.goal ? goalCard(ov) : null,
    h('button', { class: 'btn ghost', onclick: editGoal }, ov.goal ? 'Sparziel ändern' : '🎯 Sparziel festlegen'),
    h('section', { class: 'card' }, h('h2', null, '💶 Auszahlung'),
      amounts.length ? h('div', null, field('Betrag', amountSel),
        action('Auszahlung anfragen', async () => {
          const p = +amountSel.value;
          if (!(await confirmDialog(`${fmtPoints(p)} Punkte (${euro(p)}) zur Auszahlung anfragen? Die Punkte werden reserviert, bis deine Eltern ausgezahlt haben.`, { ok: 'Anfragen' }))) return;
          await call('payout_request', { p_id: crypto.randomUUID(), p_points: p });
          toast('Angefragt!', 'ok'); childWallet(view);
        }, 'btn primary'))
        : h('p', { class: 'muted' }, `Auszahlungen sind ab ${fmtPoints(ov.payout_min)} verfügbaren Punkten (${euro(ov.payout_min)}) in ${fmtPoints(ov.payout_step)}er-Schritten möglich. Restpunkte bleiben erhalten und verfallen nicht.`),
      requests.length ? h('div', { class: 'list' }, requests.map((r) => h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('b', null, euro(r.points)), h('div', { class: 'muted' }, fmtDateTime(r.requested_at), r.note ? ` · ${r.note}` : '')),
        statusBadge(r.status),
        r.status === 'requested' ? action('Zurückziehen', async () => { await call('payout_withdraw', { p_id: r.id }); childWallet(view); }, 'btn ghost small') : null))) : null),
    h('section', { class: 'card' }, h('h2', null, `🏅 Level ${lv.level} & Abzeichen`),
      h('div', { class: 'bar big' }, h('i', { style: { width: `${(lv.progress / lv.of) * 100}%` } })),
      h('p', { class: 'muted small' }, `Insgesamt bestätigt: ${fmtPoints(ov.lifetime_points)} Punkte. Auszahlungen senken dein Level nicht.`),
      h('div', { class: 'badges' }, ov.badges.map((b) => h('div', { class: `bdg ${b.done ? 'done' : ''}` },
        h('div', { class: 'medal' }, b.done ? '🏆' : '🔒'), h('b', null, b.title), h('small', null, `${b.progress}/${b.target}`))))),
    h('section', { class: 'card' }, h('h2', null, '📜 Buchungen'),
      ledger.length ? h('div', { class: 'list' }, ledger.map((l) => h('div', { class: 'item' },
        h('div', { class: 'grow' }, h('b', null, LEDGER_LABEL[l.kind]), h('div', { class: 'muted small' }, fmtDateTime(l.created_at), l.reason ? ` · ${l.reason}` : '')),
        h('b', { class: l.points > 0 ? 'ok' : 'muted' }, `${l.points > 0 ? '+' : ''}${fmtPoints(l.points)}`)))) : empty('Noch keine Buchungen.')),
    h('section', { class: 'card' }, h('h2', null, 'ℹ️ So funktionieren die Belohnungen'), ruleExplanation(ov.rule ?? state.rule)),
    installHelp(),
  );
}
