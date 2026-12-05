// Elternansicht: Prüfliste, Auszahlungen, Buchungen, Termine, Übersicht, Verwaltung.
import { h, action, go, toast, showError, confirmDialog, modal, field, select, empty, badge, promptDialog, query } from '../ui.js';
import { call, rows, sb, adminAction, serverNow } from '../api.js';
import { todayISO, fmtDate, fmtDateTime, addDays, monthName, prepStart } from '../lib/dates.js';
import { duration, euro, fmtPoints, KIND_LABEL, LEDGER_LABEL, STATUS_LABEL, timePoints, FLAG_LABEL } from '../lib/points.js';
import { examLabel, leadOf } from '../lib/plan.js';
import { state, subjectById, subjectChip, statusBadge, flagBadges, pointsLine, photoStrip, sessionSummary, achievementTitle, memberName, children, loadBase, ruleExplanation, installHelp, downloadCsv } from './common.js';
import { calendarView, examPage } from './child.js';

const fam = () => state.family;

function selectedChild() {
  const kids = children();
  const saved = localStorage.getItem('lh-child');
  return kids.find((k) => k.user_id === saved)?.user_id ?? kids[0]?.user_id ?? null;
}
function childPicker(onChange) {
  const kids = children();
  if (kids.length <= 1) return null;
  const sel = select(kids.map((k) => [k.user_id, k.display_name]), selectedChild());
  sel.addEventListener('change', () => { localStorage.setItem('lh-child', sel.value); onChange(); });
  return h('div', { class: 'row' }, h('span', { class: 'lbl' }, 'Kind:'), sel);
}
function needChild(view) {
  if (selectedChild()) return false;
  view.replaceChildren(h('section', { class: 'card' }, h('h2', null, 'Willkommen!'),
    h('p', null, 'Lege zuerst ein Kinderkonto an. Die zehn Prüfungstermine aus Untis werden dabei automatisch übernommen.'),
    h('a', { class: 'btn primary', href: '#/verwaltung' }, 'Kinderkonto anlegen')));
  return true;
}

// ---------------------------------------------------------------------------
// Prüfliste
// ---------------------------------------------------------------------------
export async function parentReview(view) {
  if (needChild(view)) return;
  const [sessions, achs, payouts] = await Promise.all([
    rows(sb.from('sessions').select('*').eq('status', 'submitted').order('submitted_at')),
    rows(sb.from('achievements').select('*').eq('status', 'submitted').order('submitted_at')),
    rows(sb.from('payout_requests').select('*').eq('status', 'requested')),
  ]);
  const ids = sessions.map((s) => s.id), aids = achs.map((a) => a.id);
  const photos = ids.length || aids.length ? await rows(sb.from('photos').select('*').is('deleted_at', null)
    .or([ids.length ? `session_id.in.(${ids.join(',')})` : null, aids.length ? `achievement_id.in.(${aids.join(',')})` : null].filter(Boolean).join(','))) : [];
  const reload = () => parentReview(view);
  view.replaceChildren(
    h('h1', null, 'Prüfliste'),
    payouts.length ? h('a', { class: 'card alert', href: '#/auszahlungen' }, `💶 ${payouts.length} offene Auszahlungsanfrage(n)`) : null,
    !sessions.length && !achs.length ? empty('Alles erledigt – nichts zu prüfen. 👍') : null,
    ...sessions.map((s) => sessionReviewCard(s, photos.filter((p) => p.session_id === s.id), reload)),
    ...achs.map((a) => achievementReviewCard(a, photos.filter((p) => p.achievement_id === a.id), reload)),
  );
}

function sessionReviewCard(s, photos, reload) {
  const compare = h('div');
  const exam = s.exam_id ? h('small', { class: 'muted' }, 'Termin verknüpft') : null;
  return h('section', { class: 'card review' },
    h('div', { class: 'row between' }, h('b', null, `📚 ${memberName(s.child_id)} – Lerneinheit`), statusBadge(s.status)),
    sessionSummary(s), exam,
    h('div', null, flagBadges(s.flags)),
    s.flags.includes('long') ? h('p', { class: 'warn small' }, `Diese Einheit ist länger als ${duration(fam().long_session_seconds)}. Bitte die Dauer prüfen – sie wird weder gekürzt noch automatisch gestoppt.`) : null,
    s.flags.some((f) => f === 'offline' || f === 'conflict') ? h('p', { class: 'warn small' }, 'Zeiten wurden offline auf dem Gerät erfasst' + (s.flags.includes('conflict') ? ' und waren widersprüchlich (angepasst)' : '') + '. Bitte prüfen.') : null,
    s.note ? h('p', null, '„', s.note, '“') : null,
    s.no_photo ? h('p', { class: 'info' }, '🗣️ Ohne Foto – bitte persönlich bestätigen: ', h('b', null, s.no_photo_desc)) : null,
    photos.length ? photoStrip(photos) : (s.no_photo ? null : h('p', { class: 'muted' }, 'Keine Fotos.')),
    compare,
    h('div', { class: 'row wrap end' },
      h('button', { class: 'btn ghost small', onclick: async () => {
        const prev = await rows(sb.from('sessions').select('*').eq('child_id', s.child_id).eq('subject_id', s.subject_id).eq('status', 'approved').neq('id', s.id).order('learn_date', { ascending: false }).limit(3));
        const pp = prev.length ? await rows(sb.from('photos').select('*').in('session_id', prev.map((x) => x.id)).is('deleted_at', null)) : [];
        compare.replaceChildren(h('div', { class: 'compare' }, h('h4', null, 'Frühere Einheiten im selben Fach'),
          prev.length ? prev.map((x) => h('div', null, sessionSummary(x), photoStrip(pp.filter((p) => p.session_id === x.id), { compareHint: false }))) : empty('Keine früheren Einheiten.')));
      } }, 'Mit früheren vergleichen'),
      action('Rückfrage', async () => {
        const m = await promptDialog('Rückfrage stellen', { label: 'Was soll ergänzt werden?', ok: 'Senden' });
        if (!m) return;
        await call('review_session', { p_session: s.id, p_action: 'query', p_message: m }); toast('Rückfrage gesendet'); reload();
      }, 'btn secondary'),
      action('Ablehnen', async () => {
        const m = await promptDialog('Ablehnen', { label: 'Kurze Erklärung für dein Kind', ok: 'Ablehnen' });
        if (!m) return;
        await call('review_session', { p_session: s.id, p_action: 'rejected', p_message: m }); toast('Abgelehnt'); reload();
      }, 'btn ghost'),
      action('✅ Freigeben …', () => approveSessionDialog(s, reload), 'btn primary')));
}

async function approveSessionDialog(s, reload) {
  const ov = await call('child_overview', { p_child: s.child_id });
  const needAck = s.flags.some((f) => ['long', 'offline', 'conflict'].includes(f));
  const result = await modal((close) => {
    const measured = s.measured_seconds ?? 0;
    let changed = false;
    const min = h('input', { type: 'number', min: 0, max: 1440, step: 1, value: Math.round(measured / 60) });
    const reason = h('textarea', { rows: 2, placeholder: 'z. B. Timer lief nach dem Lernen weiter' });
    const reasonField = field('Grund der Korrektur (Pflicht)', reason);
    reasonField.classList.add('hidden');
    const ack = h('input', { type: 'checkbox' });
    const prev = h('p', { class: 'info' });
    const secs = () => (changed ? Math.round(+min.value * 60) : measured);
    const upd = () => {
      const r = timePoints(ov.bank_seconds, secs(), ov.block_seconds, ov.points_per_block);
      prev.textContent = `Bestätigt: ${duration(secs())}. Dadurch ${fmtPoints(r.points)} neue Punkte (${euro(r.points)}); Restzeit danach ${duration(r.rest)}.` +
        (ov.legacy_bank.length ? ' (Zusätzlich wird ältere Restzeit zum früheren Satz aufgefüllt.)' : '');
      reasonField.classList.toggle('hidden', !changed);
    };
    min.addEventListener('input', () => { changed = Math.round(+min.value * 60) !== measured; upd(); });
    upd();
    return h('div', null, h('h3', null, 'Lerneinheit freigeben'),
      sessionSummary(s),
      field('Bestätigte Lernzeit (Minuten)', min, `Gemessen: ${duration(measured)}. Nur ändern, wenn die Zeit nicht stimmt.`),
      reasonField,
      needAck ? h('label', { class: 'check warn' }, ack, ` Ich habe die markierte Dauer/Zeit ausdrücklich geprüft (${s.flags.map((f) => FLAG_LABEL[f]).join(', ')}).`) : null,
      prev,
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', onclick: () => {
          if (needAck && !ack.checked) { toast('Bitte die Prüfung bestätigen.', 'error'); return; }
          if (changed && reason.value.trim().length < 3) { toast('Bitte einen Grund angeben.', 'error'); reason.focus(); return; }
          close({ seconds: secs(), reason: changed ? reason.value.trim() : null, ack: ack.checked });
        } }, 'Freigeben')));
  });
  if (!result) return;
  try {
    const r = await call('approve_session', { p_session: s.id, p_confirmed_seconds: result.seconds, p_correction_reason: result.reason, p_ack_flags: result.ack });
    toast(`Freigegeben${r.points_awarded ? ` – ${fmtPoints(r.points_awarded)} Punkte gutgeschrieben` : ' – Zeit dem Restzeit-Konto gutgeschrieben'}`, 'ok');
  } catch (e) { showError(e); }
  reload();
}

function achievementReviewCard(a, photos, reload) {
  const dupBox = h('div');
  call('achievement_duplicates', { p_id: a.id }).then((d) => {
    if (d?.length) dupBox.replaceChildren(h('p', { class: 'warn small' }, `⚠️ Mögliche Doppeleinreichung: ${d.length} Eintrag/Einträge mit gleichem Fach, Typ, Titel und Datum (${d.map((x) => STATUS_LABEL[x.status]).join(', ')}).`));
  }).catch(() => {});
  return h('section', { class: 'card review' },
    h('div', { class: 'row between' }, h('b', null, `🏆 ${memberName(a.child_id)} – ${achievementTitle(a)}`), statusBadge(a.status)),
    h('p', null, subjectChip(a.subject_id), ` ${fmtDate(a.achieved_on)} · `, a.ungraded ? h('b', null, 'unbenotet') : h('b', null, `Note ${a.grade}`),
      a.proposed_points != null ? h('span', null, ' · vorgeschlagen: ', pointsLine(a.proposed_points)) : null),
    dupBox,
    a.proof_in_person ? h('p', { class: 'info' }, '🗣️ Nachweis wird persönlich gezeigt.') : null,
    a.proof_seen_note ? h('p', { class: 'ok small' }, '✔ ', a.proof_seen_note) : null,
    photoStrip(photos),
    h('div', { class: 'row wrap end' },
      action('Persönlich eingesehen', async () => {
        const n = await promptDialog('Nachweis persönlich eingesehen', { label: 'Notiz (optional)', value: 'Original persönlich eingesehen', min: 0 });
        if (n === null) return;
        await call('achievement_proof_seen', { p_id: a.id, p_note: n }); reload();
      }, 'btn ghost small'),
      action('Rückfrage', async () => {
        const m = await promptDialog('Rückfrage stellen', { ok: 'Senden' }); if (!m) return;
        await call('review_achievement', { p_id: a.id, p_action: 'query', p_message: m }); reload();
      }, 'btn secondary'),
      action('Ablehnen', async () => {
        const m = await promptDialog('Ablehnen', { label: 'Kurze Erklärung', ok: 'Ablehnen' }); if (!m) return;
        await call('review_achievement', { p_id: a.id, p_action: 'rejected', p_message: m }); reload();
      }, 'btn ghost'),
      action('✅ Freigeben …', async () => {
        const dups = await call('achievement_duplicates', { p_id: a.id });
        const approvedDup = dups.some((d) => d.status === 'approved');
        const r = await modal((close) => {
          const pts = h('input', { type: 'number', min: 0, step: 50, value: 0 });
          const reason = h('textarea', { rows: 2, placeholder: 'Begründung' });
          const ack = h('input', { type: 'checkbox' });
          return h('div', null, h('h3', null, 'Leistung freigeben'),
            a.ungraded ? h('div', null, h('p', null, 'Unbenotet: individuelle Belohnung festlegen (0 ist möglich).'), field('Punkte', pts), field('Begründung', reason))
              : h('p', null, `${achievementTitle(a)}, Note ${a.grade}: `, pointsLine(a.proposed_points ?? 0),
                h('br'), h('small', { class: 'muted' }, 'Gilt die aktuelle Regel mehr, wird der höhere Wert gutgeschrieben.')),
            approvedDup ? h('label', { class: 'check warn' }, ack, ' Eine gleiche Leistung wurde bereits freigegeben. Ich habe geprüft, dass es sich um eine andere handelt.') : null,
            h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
              h('button', { class: 'btn primary', onclick: () => close({ points: +pts.value, reason: reason.value, ack: ack.checked }) }, 'Freigeben')));
        });
        if (!r) return;
        const res = await call('approve_achievement', { p_id: a.id, p_points: a.ungraded ? r.points : null, p_reason: a.ungraded ? r.reason : null, p_ack_duplicate: r.ack });
        toast(`Freigegeben – ${fmtPoints(res.points_awarded)} Punkte`, 'ok'); reload();
      }, 'btn primary')));
}

// ---------------------------------------------------------------------------
// Auszahlungen
// ---------------------------------------------------------------------------
export async function parentPayouts(view) {
  const list = await rows(sb.from('payout_requests').select('*').order('requested_at', { ascending: false }).limit(100));
  const open = list.filter((r) => r.status === 'requested');
  const reload = () => parentPayouts(view);
  view.replaceChildren(
    h('h1', null, 'Auszahlungen'),
    h('p', { class: 'muted' }, 'Ablauf: Kind fragt an → Punkte sind reserviert → ihr zahlt außerhalb der App aus → hier „Ausgezahlt“ bestätigen. Es gibt keine Bank-Anbindung.'),
    open.length ? open.map((r) => h('section', { class: 'card' },
      h('div', { class: 'row between' }, h('b', null, `${memberName(r.child_id)}: ${euro(r.points)}`), h('small', { class: 'muted' }, fmtDateTime(r.requested_at))),
      h('div', { class: 'row end wrap' },
        action('Ablehnen', async () => {
          const m = await promptDialog('Anfrage ablehnen', { label: 'Kurze Erklärung (Punkte werden wieder frei)', ok: 'Ablehnen' }); if (!m) return;
          await call('payout_decide', { p_id: r.id, p_action: 'rejected', p_note: m }); reload();
        }, 'btn ghost'),
        action('💶 Ausgezahlt', async () => {
          if (!(await confirmDialog(`Bestätigen, dass ${euro(r.points)} an ${memberName(r.child_id)} ausgezahlt wurden? Das Guthaben wird einmalig belastet.`, { ok: 'Ausgezahlt' }))) return;
          await call('payout_decide', { p_id: r.id, p_action: 'paid', p_note: null }); toast('Auszahlung gebucht', 'ok'); reload();
        }, 'btn primary')))) : empty('Keine offenen Anfragen.'),
    h('h2', null, 'Verlauf'),
    h('div', { class: 'list' }, list.filter((r) => r.status !== 'requested').map((r) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('b', null, `${memberName(r.child_id)}: ${euro(r.points)}`), h('div', { class: 'muted small' }, `angefragt ${fmtDateTime(r.requested_at)} · erledigt ${fmtDateTime(r.decided_at)}`, r.note ? ` · ${r.note}` : '')),
      statusBadge(r.status)))));
}

// ---------------------------------------------------------------------------
// Buchungen, Bonus, Nachtragen, Export
// ---------------------------------------------------------------------------
export async function parentLedger(view) {
  if (needChild(view)) return;
  const child = selectedChild();
  const [ov, ledger] = await Promise.all([
    call('child_overview', { p_child: child }),
    rows(sb.from('ledger').select('*').eq('child_id', child).order('id', { ascending: false }).limit(500)),
  ]);
  const reversed = new Map();
  for (const l of ledger) if (l.reverses) reversed.set(l.reverses, (reversed.get(l.reverses) ?? 0) + l.points);
  const reload = () => parentLedger(view);

  const bonus = async () => {
    const r = await modal((close) => {
      const pts = h('input', { type: 'number', min: 1, step: 1, value: 100 });
      const reason = h('textarea', { rows: 2, placeholder: 'z. B. Großer Fortschritt beim Lesen' });
      return h('div', null, h('h3', null, '🎁 Bonus vergeben'), field('Punkte', pts, '100 Punkte = 1 €'), field('Begründung', reason),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
          h('button', { class: 'btn primary', onclick: () => close({ points: +pts.value, reason: reason.value }) }, 'Gutschreiben')));
    });
    if (!r) return;
    await call('grant_bonus', { p_id: crypto.randomUUID(), p_child: child, p_points: r.points, p_reason: r.reason }).then(() => toast('Bonus gutgeschrieben', 'ok')).catch(showError);
    reload();
  };
  const manual = async () => {
    const plan = await rows(sb.from('exams').select('*').eq('child_id', child).order('exam_date'));
    const r = await modal((close) => {
      const subj = select(state.subjects.map((s) => [s.id, s.name]), state.subjects[0]?.id);
      const goal = h('input', { maxlength: 120, placeholder: 'Thema' });
      const date = h('input', { type: 'date', value: todayISO(), max: todayISO() });
      const min = h('input', { type: 'number', min: 1, max: 1440, value: 20 });
      const exam = select([['', '– kein Termin –'], ...plan.map((e) => [e.id, `${examLabel(e, subjectById(e.subject_id))} ${fmtDate(e.exam_date, { year: false })}`])], '');
      const reason = h('textarea', { rows: 2, placeholder: 'z. B. Timer vergessen, gemeinsam gelernt' });
      return h('div', null, h('h3', null, 'Lerneinheit nachtragen'), h('p', { class: 'muted small' }, 'Wird als „manuell nachgetragen“ gekennzeichnet und sofort bestätigt.'),
        field('Fach', subj), field('Thema', goal), field('Lerntag', date), field('Aktive Minuten', min), field('Termin', exam), field('Grund', reason),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
          h('button', { class: 'btn primary', onclick: () => close({ subj: subj.value, goal: goal.value, date: date.value, sec: Math.round(+min.value * 60), exam: exam.value || null, reason: reason.value }) }, 'Nachtragen')));
    });
    if (!r) return;
    await call('parent_add_session', { p_id: crypto.randomUUID(), p_child: child, p_subject: r.subj, p_goal: r.goal || 'Nachgetragen', p_learn_date: r.date, p_seconds: r.sec, p_reason: r.reason, p_exam: r.exam })
      .then(() => toast('Nachgetragen', 'ok')).catch(showError);
    reload();
  };
  const exportLedger = () => downloadCsv(`lernheld-buchungen-${todayISO()}.csv`,
    ['Nr', 'Datum', 'Art', 'Punkte', 'Euro', 'Saldo danach', 'Lernzeit (s)', 'Begründung', 'Berichtigt Nr'],
    [...ledger].reverse().map((l) => [l.id, fmtDateTime(l.created_at), LEDGER_LABEL[l.kind], l.points, (l.points / 100).toFixed(2).replace('.', ','), l.balance_after, l.seconds ?? '', l.reason ?? '', l.reverses ?? '']));
  const exportSessions = async () => {
    const ss = await rows(sb.from('sessions').select('*').eq('child_id', child).neq('status', 'discarded').order('learn_date'));
    downloadCsv(`lernheld-lernverlauf-${todayISO()}.csv`,
      ['Lerntag', 'Fach', 'Thema', 'Status', 'Gemessen (min)', 'Bestätigt (min)', 'Punkte', 'Hinweise', 'Was gelernt', 'Ohne Foto'],
      ss.map((s) => [s.learn_date, subjectById(s.subject_id)?.name, s.goal, STATUS_LABEL[s.status], s.measured_seconds != null ? (s.measured_seconds / 60).toFixed(1).replace('.', ',') : '',
        s.confirmed_seconds != null ? (s.confirmed_seconds / 60).toFixed(1).replace('.', ',') : '', s.points_awarded ?? '', s.flags.map((f) => FLAG_LABEL[f]).join(', '), s.note ?? '', s.no_photo ? s.no_photo_desc : '']));
  };

  view.replaceChildren(
    h('h1', null, 'Buchungen'), childPicker(reload),
    h('section', { class: 'card' }, h('div', { class: 'stats' },
      h('div', null, h('small', null, 'Guthaben (offen)'), h('b', null, euro(ov.balance))),
      h('div', null, h('small', null, 'davon reserviert'), h('b', null, euro(ov.reserved))),
      h('div', null, h('small', null, 'Level'), h('b', null, ov.level)),
      h('div', null, h('small', null, 'Restzeit'), h('b', null, duration(ov.bank_seconds))))),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn primary', onclick: bonus }, '🎁 Bonus'),
      h('button', { class: 'btn secondary', onclick: manual }, '➕ Lernzeit nachtragen'),
      h('button', { class: 'btn ghost', onclick: exportLedger }, '⬇ Buchungsjournal (CSV)'),
      h('button', { class: 'btn ghost', onclick: () => exportSessions().catch(showError) }, '⬇ Lernverlauf (CSV)')),
    h('div', { class: 'list' }, ledger.map((l) => h('div', { class: 'item' },
      h('div', { class: 'grow' }, h('b', null, `#${l.id} ${LEDGER_LABEL[l.kind]}`), h('div', { class: 'muted small' }, fmtDateTime(l.created_at), l.reason ? ` · ${l.reason}` : '', l.reverses ? ` · berichtigt #${l.reverses}` : '')),
      h('div', { class: 'right' }, h('b', null, `${l.points > 0 ? '+' : ''}${fmtPoints(l.points)}`), h('small', { class: 'muted' }, `Saldo ${fmtPoints(l.balance_after)}`),
        l.kind !== 'correction' && !(reversed.get(l.id) && (l.points + reversed.get(l.id) === 0)) ? h('button', { class: 'mini', onclick: async () => {
          const r = await modal((close) => {
            const pts = h('input', { type: 'number', min: 1, max: Math.abs(l.points), value: Math.abs(l.points + (reversed.get(l.id) ?? 0)) });
            const reason = h('textarea', { rows: 2, placeholder: 'z. B. Versehentlich doppelt gebucht' });
            return h('div', null, h('h3', null, `Gegenbuchung zu #${l.id}`), h('p', { class: 'muted small' }, 'Für versehentliche Buchungen. Die ursprüngliche Buchung bleibt sichtbar. Keine Strafabzüge.'),
              l.kind === 'payout' ? h('p', null, 'Die irrtümlich gebuchte Auszahlung wird vollständig zurückgegeben.') : field('Punkte zurücknehmen', pts),
              field('Begründung', reason),
              h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
                h('button', { class: 'btn danger', onclick: () => close({ points: +pts.value, reason: reason.value }) }, 'Gegenbuchen')));
          });
          if (!r) return;
          await call('reverse_ledger', { p_id: crypto.randomUUID(), p_entry: l.id, p_points: l.kind === 'payout' ? null : r.points, p_reason: r.reason }).catch(showError);
          reload();
        } }, 'Gegenbuchung') : null)))),
  );
}

// ---------------------------------------------------------------------------
// Termine
// ---------------------------------------------------------------------------
async function editExamDialog(e, child) {
  const r = await modal((close) => {
    const subj = select(state.subjects.map((s) => [s.id, `${s.code} – ${s.name}`]), e?.subject_id ?? state.subjects[0]?.id);
    const kind = select(Object.entries(KIND_LABEL), e?.kind ?? 'test');
    const title = h('input', { value: e?.title ?? '', maxlength: 80, placeholder: 'z. B. Schularbeit 2' });
    const date = h('input', { type: 'date', value: e?.exam_date ?? todayISO() });
    const time = h('input', { type: 'time', value: e?.exam_time?.slice(0, 5) ?? '' });
    const topics = h('textarea', { rows: 3, maxlength: 2000, placeholder: 'Lernstoff (optional)' }, e?.topics ?? '');
    const lead = h('input', { type: 'number', min: 1, max: 60, value: e?.lead_days ?? '', placeholder: `Standard: ${fam().default_lead_days}` });
    const status = select([['planned', 'Geplant'], ['cancelled', 'Abgesagt']], e?.status ?? 'planned');
    const source = h('input', { value: 'Manuell (Eltern)', maxlength: 80 });
    return h('div', null, h('h3', null, e ? 'Termin bearbeiten' : 'Neuer Termin'),
      field('Fach', subj), field('Leistungsart', kind), field('Titel', title), field('Datum (Prüfung/Abgabe)', date), field('Uhrzeit (optional)', time),
      field('Lernstoff', topics), field('Vorlauf in Tagen', lead, 'Leer = Familienstandard. Bei Verschiebung werden nur künftige Vorschläge neu geplant.'),
      field('Status', status), field('Quelle der Änderung', source),
      h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
        h('button', { class: 'btn primary', onclick: () => close({ subj: subj.value, kind: kind.value, title: title.value || KIND_LABEL[kind.value], date: date.value, time: time.value || null,
          topics: topics.value, lead: lead.value ? +lead.value : null, status: status.value, source: source.value }) }, 'Speichern')));
  });
  if (!r) return null;
  return call('upsert_exam', { p_id: e?.id ?? null, p_child: e?.child_id ?? child, p_subject: r.subj, p_kind: r.kind, p_title: r.title, p_exam_date: r.date,
    p_exam_time: r.time, p_topics: r.topics, p_lead_days: r.lead, p_status: r.status, p_source: r.source });
}

export async function parentCalendar(view) {
  if (needChild(view)) return;
  const child = selectedChild();
  const inner = h('div');
  view.replaceChildren(h('div', { class: 'row between' }, h('h1', null, 'Termine'),
    action('+ Neuer Termin', async () => { const e = await editExamDialog(null, child); if (e) { toast('Gespeichert', 'ok'); go(`#/termin/${e.id}`); } }, 'btn primary')),
  childPicker(() => parentCalendar(view)), inner);
  await calendarView(inner, { parent: true, childId: child });
}

export async function parentExam(view, params) {
  await examPage(view, params, { parent: true, onEdit: async (e) => { try { if (await editExamDialog(e)) parentExam(view, params); } catch (err) { showError(err); } } });
  const back = h('a', { class: 'link', href: '#/termine' }, '← Alle Termine');
  view.prepend(back);
}

// ---------------------------------------------------------------------------
// Übersicht
// ---------------------------------------------------------------------------
export async function parentOverview(view) {
  if (needChild(view)) return;
  const q = query();
  const now = todayISO(serverNow());
  const y = +(q.get('y') ?? now.slice(0, 4)), m = +(q.get('m') ?? now.slice(5, 7));
  const prev = m === 1 ? [y - 1, 12] : [y, m - 1], next = m === 12 ? [y + 1, 1] : [y, m + 1];
  const child = selectedChild();
  const from = `${y}-${String(m).padStart(2, '0')}-01`;
  const to = addDays(`${next[0]}-${String(next[1]).padStart(2, '0')}-01`, -1);
  const [mo, days, exams, sess] = await Promise.all([
    call('monthly_overview', { p_year: y, p_month: m }),
    call('learning_by_day', { p_child: child, p_from: from, p_to: to }),
    rows(sb.from('exams').select('*').eq('child_id', child).order('exam_date')),
    rows(sb.from('sessions').select('exam_id,status,confirmed_seconds,measured_seconds').eq('child_id', child).not('exam_id', 'is', null)),
  ]);
  const max = Math.max(1200, ...days.map((d) => d.confirmed_seconds + d.pending_seconds));
  const prepOf = (id) => sess.filter((s) => s.exam_id === id).reduce((acc, s) => {
    if (s.status === 'approved') acc.ok += s.confirmed_seconds ?? 0;
    else if (['submitted', 'draft', 'query'].includes(s.status)) acc.pend += s.measured_seconds ?? 0;
    return acc;
  }, { ok: 0, pend: 0 });
  view.replaceChildren(
    h('h1', null, 'Übersicht'), childPicker(() => parentOverview(view)),
    h('div', { class: 'row between' },
      h('a', { class: 'btn ghost small', href: `#/uebersicht?y=${prev[0]}&m=${prev[1]}` }, '‹'),
      h('h2', null, `${monthName(m)} ${y}`),
      h('a', { class: 'btn ghost small', href: `#/uebersicht?y=${next[0]}&m=${next[1]}` }, '›')),
    h('p', { class: 'muted small' }, `Zeitraum: ${fmtDate(mo.period_from)} – ${fmtDate(mo.period_to)}. „Reserviert“ und „offene Verpflichtung“ sind Stichtagswerte vom ${fmtDateTime(mo.as_of)}.`),
    ...mo.children.map((c) => h('section', { class: 'card' }, h('h3', null, c.name), h('div', { class: 'stats' },
      h('div', null, h('small', null, 'Neu verdient (Monat)'), h('b', null, fmtPoints(c.earned_points)), h('small', null, euro(c.earned_points))),
      h('div', null, h('small', null, 'Ausgezahlt (Monat)'), h('b', null, euro(c.paid_cents))),
      h('div', null, h('small', null, 'Bestätigte Lernzeit (Monat)'), h('b', null, duration(c.confirmed_seconds))),
      h('div', null, h('small', null, 'Reserviert (jetzt)'), h('b', null, euro(c.reserved_now))),
      h('div', null, h('small', null, 'Offene Verpflichtung (jetzt)'), h('b', null, euro(c.open_obligation_now)))))),
    h('section', { class: 'card' }, h('h3', null, 'Lernzeit je Tag'),
      days.length ? h('div', { class: 'month-bars' }, days.map((d) => h('div', { class: 'mb', title: `${fmtDate(d.day)}: ${duration(d.confirmed_seconds)} bestätigt, ${duration(d.pending_seconds)} ungeprüft` },
        h('div', { class: 'wbar' }, h('i', { class: 'ok', style: { height: `${(d.confirmed_seconds / max) * 100}%` } }), h('i', { class: 'pend', style: { height: `${(d.pending_seconds / max) * 100}%` } })),
        h('small', null, d.day.slice(8))))) : empty('Keine Lernzeit in diesem Monat.')),
    h('section', { class: 'card' }, h('h3', null, 'Vorbereitung je Prüfung'),
      h('div', { class: 'list' }, exams.map((e) => {
        const p = prepOf(e.id);
        return h('a', { class: 'item', href: `#/termin/${e.id}` }, subjectChip(e.subject_id),
          h('div', { class: 'grow' }, h('b', null, examLabel(e, subjectById(e.subject_id))), h('div', { class: 'muted small' }, fmtDate(e.exam_date))),
          h('div', { class: 'right' }, h('b', null, duration(p.ok)), p.pend ? h('small', { class: 'muted' }, `+ ${duration(p.pend)} ungeprüft`) : null));
      }))),
  );
}

// ---------------------------------------------------------------------------
// Verwaltung
// ---------------------------------------------------------------------------
export async function parentAdmin(view, { onLogout }) {
  await loadBase();
  const reload = () => parentAdmin(view, { onLogout });
  const rule = state.rule;
  const f = fam();

  const addChild = async () => {
    const r = await modal((close) => {
      const name = h('input', { maxlength: 40, placeholder: 'Vorname' });
      const user = h('input', { maxlength: 24, placeholder: 'z. B. max', autocapitalize: 'none', autocomplete: 'off' });
      const pw = h('input', { type: 'text', minlength: 8, placeholder: 'mind. 8 Zeichen', autocomplete: 'new-password' });
      return h('div', null, h('h3', null, 'Kinderkonto anlegen'),
        h('p', { class: 'muted small' }, 'Keine E-Mail nötig. Das Kind meldet sich mit Benutzername und Passwort an.'),
        field('Name', name), field('Benutzername', user, 'Nur Kleinbuchstaben, Ziffern, Punkt, Bindestrich.'), field('Passwort', pw),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
          h('button', { class: 'btn primary', onclick: () => close({ display_name: name.value, username: user.value.trim().toLowerCase(), password: pw.value }) }, 'Anlegen')));
    });
    if (!r) return;
    try {
      await adminAction({ action: 'create_child', ...r });
      toast(`Kinderkonto „${r.username}“ angelegt`, 'ok');
      const who = await call('whoami'); state.family = who.family;
      reload();
    } catch (e) { showError(e); }
  };
  const resetPw = async (k) => {
    const pw = await promptDialog(`Neues Passwort für ${k.display_name}`, { multiline: false, min: 8, ok: 'Setzen' });
    if (!pw) return;
    await adminAction({ action: 'reset_child_password', child_id: k.user_id, password: pw }).then(() => toast('Passwort geändert', 'ok')).catch(showError);
  };
  const addParent = async () => {
    const r = await modal((close) => {
      const name = h('input', { maxlength: 40 }); const email = h('input', { type: 'email' }); const pw = h('input', { type: 'text', minlength: 8 });
      return h('div', null, h('h3', null, 'Weiteren Elternteil hinzufügen'), field('Name', name), field('E-Mail', email), field('Startpasswort', pw, 'Bitte nach der ersten Anmeldung ändern.'),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
          h('button', { class: 'btn primary', onclick: () => close({ display_name: name.value, email: email.value, password: pw.value }) }, 'Hinzufügen')));
    });
    if (!r) return;
    await adminAction({ action: 'create_parent', ...r }).then(() => { toast('Elternteil hinzugefügt', 'ok'); reload(); }).catch(showError);
  };
  const editSubject = async (s) => {
    const r = await modal((close) => {
      const code = h('input', { value: s?.code ?? '', maxlength: 12 }); const name = h('input', { value: s?.name ?? '', maxlength: 60 });
      const color = h('input', { type: 'color', value: s?.color ?? '#5b6cff' }); const arch = h('input', { type: 'checkbox', checked: s?.archived ?? false });
      return h('div', null, h('h3', null, s ? 'Fach bearbeiten' : 'Neues Fach'), field('Kürzel', code), field('Name', name), field('Farbe', color),
        h('label', { class: 'check' }, arch, ' archiviert (nicht mehr zur Auswahl)'),
        h('div', { class: 'row end' }, h('button', { class: 'btn ghost', onclick: () => close() }, 'Abbrechen'),
          h('button', { class: 'btn primary', onclick: () => close({ code: code.value, name: name.value, color: color.value, archived: arch.checked }) }, 'Speichern')));
    });
    if (!r) return;
    await call('upsert_subject', { p_id: s?.id ?? null, p_code: r.code, p_name: r.name, p_color: r.color, p_archived: r.archived }).catch(showError);
    reload();
  };

  // Regeln
  const ppb = h('input', { type: 'number', min: 1, value: rule.time_points_per_block });
  const blk = h('input', { type: 'number', min: 1, value: Math.round(rule.time_block_seconds / 60) });
  const gradeInputs = {};
  const gradeTable = h('table', { class: 'tbl' }, h('thead', null, h('tr', null, h('th', null, ''), ...[1, 2, 3].map((g) => h('th', null, `Note ${g}`)))),
    h('tbody', null, Object.keys(KIND_LABEL).map((k) => h('tr', null, h('td', null, KIND_LABEL[k]),
      ...[0, 1, 2].map((i) => h('td', null, gradeInputs[`${k}${i}`] = h('input', { type: 'number', min: 0, step: 50, value: rule.grade_points[k][i], class: 'num' })))))));
  const lead = h('input', { type: 'number', min: 1, max: 60, value: f.default_lead_days });
  const longMin = h('input', { type: 'number', min: 30, value: Math.round(f.long_session_seconds / 60) });
  const pauseMin = h('input', { type: 'number', min: 5, max: 120, value: f.pause_hint_minutes });

  view.replaceChildren(
    h('h1', null, 'Verwaltung'),
    h('section', { class: 'card' }, h('h2', null, 'Kinder'),
      h('div', { class: 'list' }, children().map((k) => h('div', { class: 'item' }, h('div', { class: 'grow' }, h('b', null, k.display_name), h('div', { class: 'muted small' }, `Benutzername: ${k.username}`)),
        h('button', { class: 'btn ghost small', onclick: () => resetPw(k) }, 'Passwort ändern')))),
      h('button', { class: 'btn primary', onclick: addChild }, '+ Kinderkonto anlegen'),
      f.exams_seeded_at ? h('p', { class: 'muted small' }, `Starttermine übernommen am ${fmtDateTime(f.exams_seeded_at)}.`) : h('p', { class: 'muted small' }, 'Beim ersten Kinderkonto werden die zehn Untis-Termine übernommen.')),
    h('section', { class: 'card' }, h('h2', null, 'Eltern'),
      h('div', { class: 'list' }, state.members.filter((m) => m.role === 'parent').map((p) => h('div', { class: 'item' }, h('b', null, p.display_name)))),
      h('button', { class: 'btn ghost', onclick: addParent }, '+ Elternteil hinzufügen')),
    h('section', { class: 'card' }, h('h2', null, 'Fächer'),
      h('div', { class: 'chips' }, state.subjects.map((s) => h('button', { class: `subj ${s.archived ? 'archived' : ''}`, style: { '--c': s.color }, onclick: () => editSubject(s) }, h('b', null, s.code), h('small', null, s.name)))),
      h('button', { class: 'btn ghost', onclick: () => editSubject(null) }, '+ Fach')),
    h('section', { class: 'card' }, h('h2', null, `Belohnungsregeln (Version ${rule.version})`),
      h('p', { class: 'muted small' }, 'Änderungen gelten für künftige Einträge. Bereits zugesagte und gutgeschriebene Belohnungen sowie gesammelte Restzeit werden nie schlechter bewertet. Es gibt keine Obergrenze.'),
      h('div', { class: 'row wrap' }, field('Punkte', ppb), h('span', { class: 'lbl' }, 'je'), field('Minuten Lernzeit', blk)),
      gradeTable,
      action('Neue Regelversion speichern', async () => {
        const gp = Object.fromEntries(Object.keys(KIND_LABEL).map((k) => [k, [0, 1, 2, 3, 4].map((i) => (i < 3 ? Math.max(0, Math.round(+gradeInputs[`${k}${i}`].value)) : rule.grade_points[k][i] ?? 0))]));
        if (!(await confirmDialog('Neue Regelversion für künftige Einträge speichern?'))) return;
        await call('set_reward_rules', { p_points_per_block: Math.round(+ppb.value), p_block_minutes: Math.round(+blk.value), p_grade_points: gp });
        toast('Regeln gespeichert', 'ok'); reload();
      }, 'btn primary')),
    h('section', { class: 'card' }, h('h2', null, 'Einstellungen'),
      field('Standard-Lernvorlauf (Tage)', lead), field('Hinweis „lange Einheit“ ab Minuten', longMin, 'Nur ein Prüfhinweis – nichts wird gekürzt oder gestoppt.'),
      field('Pausenvorschlag nach Minuten', pauseMin),
      action('Speichern', async () => {
        const who = await call('update_family_settings', { p_default_lead_days: +lead.value, p_long_session_minutes: +longMin.value, p_pause_hint_minutes: +pauseMin.value });
        state.family = who.family; toast('Gespeichert', 'ok');
      }, 'btn primary')),
    h('section', { class: 'card' }, h('h2', null, 'Erinnerungen'),
      h('p', null, 'Hinweise zum Lernbeginn, zu den Lernaufgaben des Tages und am Tag vor der Prüfung erscheinen beim Öffnen der App auf der Startseite des Kindes.'),
      h('p', { class: 'muted small' }, 'Push-Benachrichtigungen bei geschlossener App sind in dieser Version nicht eingebaut: Auf iPhone/iPad funktionieren Web-Push-Nachrichten nur bei installierter App (ab iOS 16.4) und benötigen zusätzlich einen Push-Server mit Zeitplan. Kalender und Lernplanung funktionieren ohne jede Benachrichtigungsberechtigung.')),
    h('section', { class: 'card' }, h('h2', null, 'Regeln für das Kind'), ruleExplanation(rule)),
    installHelp(),
    h('button', { class: 'btn danger', onclick: onLogout }, 'Abmelden'),
  );
}
