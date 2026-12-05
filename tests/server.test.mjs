// Integrationstests gegen die lokale Supabase-Instanz.
// Start: npx supabase start && npx supabase functions serve  (zweites Terminal), dann: npm run test:server
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeFamily, sessionWithSeconds, approve, overview, rpc, uuid, db, closeDb, client, env } from './helpers.mjs';

after(closeDb);

const rejects = async (p, hint) => {
  try { await p; } catch (e) { if (hint) assert.equal(e.hint, hint, `erwartet ${hint}, erhalten ${e.hint}: ${e.message}`); return e; }
  assert.fail('Fehler erwartet' + (hint ? ` (${hint})` : ''));
};

async function achievement(f, kind, grade, { title = 'SA 1', date = '2026-11-20', ungraded = false, exam = null, subject = 'M' } = {}) {
  const id = uuid();
  await rpc(f.child, 'achievement_save', { p_id: id, p_kind: kind, p_subject: f.subj[subject], p_title: title, p_date: date,
    p_grade: grade, p_ungraded: ungraded, p_exam: exam, p_proof_in_person: true });
  await rpc(f.child, 'achievement_submit', { p_id: id });
  return id;
}

test('1: Schularbeit-Einser = 2000 Punkte, Test-Dreier = 150 Punkte', async () => {
  const f = await makeFamily('t1');
  const a = await achievement(f, 'schularbeit', 1);
  const r = await rpc(f.parent, 'approve_achievement', { p_id: a, p_points: null, p_reason: null, p_ack_duplicate: false });
  assert.equal(r.points_awarded, 2000);
  assert.equal((await overview(f)).balance, 2000); // 20,00 €
  const b = await achievement(f, 'test', 3, { title: 'Test 1' });
  await rpc(f.parent, 'approve_achievement', { p_id: b, p_points: null, p_reason: null, p_ack_duplicate: false });
  assert.equal((await overview(f)).balance, 2150); // +1,50 €
  // Note 4/5: keine Punkte, aber auch kein Abzug
  const c = await achievement(f, 'test', 5, { title: 'Test 2' });
  const rc = await rpc(f.parent, 'approve_achievement', { p_id: c, p_points: null, p_reason: null, p_ack_duplicate: false });
  assert.equal(rc.points_awarded, 0);
  assert.equal((await overview(f)).balance, 2150);
  // doppelte Freigabe -> keine zweite Gutschrift
  await rejects(rpc(f.parent, 'approve_achievement', { p_id: a, p_points: null, p_reason: null, p_ack_duplicate: false }), 'ALREADY');
  assert.equal((await overview(f)).balance, 2150);
});

test('2: 2×10 min = 25 Punkte über Tagesgrenze; 59 min = 50 Punkte + 19 min Rest; +1 min = 75', async () => {
  const f = await makeFamily('t2');
  const s1 = await sessionWithSeconds(f, 600, { startAt: '2026-11-29T21:00:00Z' }); // Sonntag
  const s2 = await sessionWithSeconds(f, 600, { startAt: '2026-11-30T15:00:00Z' }); // Montag, neue Woche
  await approve(f, s1, 600);
  let o = await overview(f);
  assert.equal(o.balance, 0);
  assert.equal(o.bank_seconds, 600);
  assert.equal(o.seconds_to_next_block, 600);
  await approve(f, s2, 600);
  o = await overview(f);
  assert.equal(o.balance, 25);
  assert.equal(o.bank_seconds, 0);

  const g = await makeFamily('t2b');
  const a = await sessionWithSeconds(g, 59 * 60);
  await approve(g, a, 59 * 60);
  o = await overview(g);
  assert.equal(o.balance, 50);
  assert.equal(o.bank_seconds, 19 * 60);
  const b = await sessionWithSeconds(g, 60);
  await approve(g, b, 60);
  assert.equal((await overview(g)).balance, 75);
});

test('3: 120 min = 150 Punkte, 800 min/Woche = 1000 Punkte, keine Obergrenze', async () => {
  const f = await makeFamily('t3');
  const s = await sessionWithSeconds(f, 120 * 60);
  await approve(f, s, 120 * 60);
  assert.equal((await overview(f)).balance, 150);

  const g = await makeFamily('t3b');
  // 800 Minuten in einer Woche: 8 Einheiten à 100 min (Mo–Do), alle bestätigt
  const days = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
  for (let i = 0; i < 8; i++) {
    const id = await sessionWithSeconds(g, 6000, { startAt: `${days[i % 4]}T${i < 4 ? '08' : '14'}:00:00Z` });
    await approve(g, id, 6000);
  }
  let o = await overview(g);
  assert.equal(o.balance, 1000); // = 10 €
  // weitere Lernzeit und Notenbelohnung bleiben möglich
  const more = await sessionWithSeconds(g, 1200);
  await approve(g, more, 1200);
  const a = await achievement(g, 'test', 1, { title: 'Test X' });
  await rpc(g.parent, 'approve_achievement', { p_id: a, p_points: null, p_reason: null, p_ack_duplicate: false });
  o = await overview(g);
  assert.equal(o.balance, 1525);
  // Lerntage-Übersicht ordnet dem tatsächlichen Lerntag zu
  const byDay = await rpc(g.parent, 'learning_by_day', { p_child: g.childId, p_from: '2026-11-23', p_to: '2026-11-26' });
  assert.equal(byDay.length, 4);
  assert.ok(byDay.every((d) => d.confirmed_seconds === 12000));
});

test('3b: Einheit über Mitternacht wird auf zwei Tage aufgeteilt, ohne Restzeitverlust', async () => {
  const f = await makeFamily('t3c');
  // 23:30 bis 00:30 Wiener Zeit (UTC+1 im Dezember)
  const id = await sessionWithSeconds(f, 3600, { startAt: '2026-12-01T22:30:00Z' });
  await approve(f, id, 3600);
  const byDay = await rpc(f.parent, 'learning_by_day', { p_child: f.childId, p_from: '2026-12-01', p_to: '2026-12-02' });
  assert.deepEqual(byDay.map((d) => [d.day, d.confirmed_seconds]), [['2026-12-01', 1800], ['2026-12-02', 1800]]);
  assert.equal((await overview(f)).balance, 75);
});

test('4 + 9: Auszahlung ab 1000, Reservierung, Ablehnen, einmalige Auszahlung, Level bleibt', async () => {
  const f = await makeFamily('t4');
  await rpc(f.parent, 'grant_bonus', { p_id: uuid(), p_child: f.childId, p_points: 999, p_reason: 'Besonderer Fortschritt' });
  await rejects(rpc(f.child, 'payout_request', { p_id: uuid(), p_points: 1000 }), 'INSUFFICIENT');
  await rpc(f.parent, 'grant_bonus', { p_id: uuid(), p_child: f.childId, p_points: 501, p_reason: 'Referat-Vorbereitung' });
  let o = await overview(f);
  assert.equal(o.available, 1500);
  assert.equal(o.level, 2);
  await rejects(rpc(f.child, 'payout_request', { p_id: uuid(), p_points: 1500 }), 'STEP');
  const req1 = uuid();
  await rpc(f.child, 'payout_request', { p_id: req1, p_points: 1000 });
  o = await overview(f);
  assert.equal(o.reserved, 1000);
  assert.equal(o.available, 500);
  assert.equal(o.balance, 1500);
  // reservierte Punkte nicht doppelt verwendbar
  await rejects(rpc(f.child, 'payout_request', { p_id: uuid(), p_points: 1000 }), 'INSUFFICIENT');
  // Ablehnen gibt frei
  await rpc(f.parent, 'payout_decide', { p_id: req1, p_action: 'rejected', p_note: 'Bitte nächste Woche' });
  o = await overview(f);
  assert.equal(o.reserved, 0);
  assert.equal(o.available, 1500);
  // erneut anfragen, auszahlen – doppelt bestätigen bucht nur einmal
  const req2 = uuid();
  await rpc(f.child, 'payout_request', { p_id: req2, p_points: 1000 });
  await rpc(f.parent, 'payout_decide', { p_id: req2, p_action: 'paid', p_note: null });
  await rpc(f.parent, 'payout_decide', { p_id: req2, p_action: 'paid', p_note: null });
  await rejects(rpc(f.parent, 'payout_decide', { p_id: req2, p_action: 'rejected', p_note: 'x' }), 'STATE');
  o = await overview(f);
  assert.equal(o.balance, 500);
  assert.equal(o.reserved, 0);
  assert.equal(o.level, 2, 'Level sinkt nicht durch Auszahlung');
  assert.equal(o.lifetime_points, 1500);
  const payouts = (await f.parent.from('ledger').select('*').eq('kind', 'payout')).data;
  assert.equal(payouts.length, 1);
  assert.equal(payouts[0].points, -1000);
  // Zurückziehen durch das Kind
  await rpc(f.parent, 'grant_bonus', { p_id: uuid(), p_child: f.childId, p_points: 500, p_reason: 'Extra-Übung' });
  const req3 = uuid();
  await rpc(f.child, 'payout_request', { p_id: req3, p_points: 1000 });
  await rpc(f.child, 'payout_withdraw', { p_id: req3 });
  assert.equal((await overview(f)).available, 1000);
});

test('5: Doppelklicks und parallele Anfragen buchen nicht doppelt', async () => {
  const f = await makeFamily('t5');
  const s = await sessionWithSeconds(f, 2400);
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => approve(f, s, 2400)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal((await overview(f)).balance, 50);

  // gleicher Bonus (gleiche ID) mehrfach parallel
  const bonusId = uuid();
  await Promise.allSettled(Array.from({ length: 5 }, () => rpc(f.parent, 'grant_bonus', { p_id: bonusId, p_child: f.childId, p_points: 1450, p_reason: 'Bonus' })));
  assert.equal((await overview(f)).balance, 1500);

  // parallele Auszahlungsanfragen mit unterschiedlichen IDs: nur eine darf reservieren
  const reqs = await Promise.allSettled(Array.from({ length: 5 }, () => rpc(f.child, 'payout_request', { p_id: uuid(), p_points: 1000 })));
  assert.equal(reqs.filter((r) => r.status === 'fulfilled').length, 1);
  let o = await overview(f);
  assert.equal(o.reserved, 1000);
  // gleichzeitig "ausgezahlt" bestätigen
  const reqId = (await f.parent.from('payout_requests').select('id').eq('status', 'requested')).data[0].id;
  await Promise.allSettled(Array.from({ length: 5 }, () => rpc(f.parent, 'payout_decide', { p_id: reqId, p_action: 'paid', p_note: null })));
  o = await overview(f);
  assert.equal(o.balance, 500);
  assert.equal(o.reserved, 0);
  // Guthaben stimmt mit Journal überein
  const { rows } = await db().query('select coalesce(sum(points),0)::int s from ledger where child_id=$1', [f.childId]);
  assert.equal(rows[0].s, o.balance);
});

test('6: Pausen zählen nicht, Wiederholungen sind idempotent, nur eine aktive Einheit, Offline wird markiert', async () => {
  const f = await makeFamily('t6');
  const id = uuid();
  const start = { p_id: id, p_event_id: uuid(), p_subject: f.subj.D, p_goal: 'Lesen', p_exam: null, p_task: null };
  await rpc(f.child, 'session_start', start);
  await rpc(f.child, 'session_start', start); // Wiederholung -> gleiche Einheit
  // zweite Einheit (anderes Gerät/Tab) wird abgelehnt – auch parallel
  const parallel = await Promise.allSettled(Array.from({ length: 4 }, () =>
    rpc(f.child, 'session_start', { ...start, p_id: uuid(), p_event_id: uuid() })));
  assert.ok(parallel.every((r) => r.status === 'rejected' && r.reason.hint === 'ACTIVE_EXISTS'));
  const { rows: act } = await db().query(`select count(*)::int n from sessions where child_id=$1 and status in ('running','paused')`, [f.childId]);
  assert.equal(act[0].n, 1);
  // Zeitpunkte setzen: 10 min lernen, 30 min Pause, 5 min lernen
  const pauseId = uuid();
  await rpc(f.child, 'session_event', { p_session: id, p_event_id: pauseId, p_kind: 'pause' });
  await rpc(f.child, 'session_event', { p_session: id, p_event_id: pauseId, p_kind: 'pause' }); // Doppelklick
  await rpc(f.child, 'session_event', { p_session: id, p_event_id: uuid(), p_kind: 'resume' });
  await rejects(rpc(f.child, 'session_event', { p_session: id, p_event_id: uuid(), p_kind: 'resume' }), 'STATE');
  const t0 = Date.now() - 45 * 60000;
  await db().query(`update session_events set at = to_timestamp($2/1000.0) + case kind when 'start' then interval '0' when 'pause' then interval '10 min' else interval '40 min' end where session_id=$1`, [id, t0]);
  // "Neu laden": Zustand vom Server holen
  const reload = (await f.child.from('sessions').select('*').eq('status', 'running')).data;
  assert.equal(reload.length, 1);
  await rpc(f.child, 'session_event', { p_session: id, p_event_id: uuid(), p_kind: 'stop' });
  const s = (await f.child.from('sessions').select('*').eq('id', id)).data[0];
  assert.equal(s.status, 'draft');
  assert.ok(Math.abs(s.measured_seconds - 15 * 60) <= 2, `aktive Zeit ${s.measured_seconds}`);

  // Offline erfasste Einheit wird markiert und braucht ausdrückliche Prüfung
  const off = uuid();
  const offStart = new Date(Date.now() - 30 * 60000).toISOString();
  await rpc(f.child, 'session_start', { p_id: off, p_event_id: uuid(), p_subject: f.subj.E, p_goal: 'Vokabeln', p_exam: null, p_task: null, p_client_at: offStart, p_offline: true });
  await rpc(f.child, 'session_event', { p_session: off, p_event_id: uuid(), p_kind: 'stop', p_client_at: new Date(Date.now() - 5 * 60000).toISOString(), p_offline: true });
  await rpc(f.child, 'session_update', { p_session: off, p_subject: f.subj.E, p_goal: 'Vokabeln', p_exam: null, p_task: null, p_note: null, p_no_photo: true, p_no_photo_desc: 'Abgefragt' });
  await rpc(f.child, 'session_submit', { p_session: off });
  const so = (await f.child.from('sessions').select('*').eq('id', off)).data[0];
  assert.ok(so.flags.includes('offline'));
  assert.ok(Math.abs(so.measured_seconds - 25 * 60) <= 2);
  await rejects(approve(f, off, so.measured_seconds, { ack: false }), 'ACK_REQUIRED');
  // widersprüchliche Offline-Zeit (in der Zukunft) -> conflict
  const c = uuid();
  await rpc(f.child, 'session_start', { p_id: c, p_event_id: uuid(), p_subject: f.subj.E, p_goal: 'X', p_exam: null, p_task: null, p_client_at: new Date(Date.now() + 3600e3).toISOString(), p_offline: true });
  const sc = (await f.child.from('sessions').select('flags').eq('id', c)).data[0];
  assert.ok(sc.flags.includes('conflict'));
});

test('6b: lange Einheit > 2 h: keine Kürzung, aber ausdrückliche Prüfung; Korrektur nur mit Grund', async () => {
  const f = await makeFamily('t6b');
  const s = await sessionWithSeconds(f, 3 * 3600);
  const row = (await f.child.from('sessions').select('*').eq('id', s)).data[0];
  assert.ok(row.flags.includes('long'));
  await rejects(approve(f, s, 3 * 3600, { ack: false }), 'ACK_REQUIRED');
  await rejects(approve(f, s, 3600, { ack: true }), 'REASON_REQUIRED');
  await approve(f, s, 3 * 3600, { ack: true });
  assert.equal((await overview(f)).balance, 225); // vollständig vergütet
  const g = await makeFamily('t6c');
  const t = await sessionWithSeconds(g, 3 * 3600);
  await approve(g, t, 3600, { ack: true, reason: 'Timer vergessen, laut Arbeit ca. 1 h' });
  assert.equal((await overview(g)).balance, 75);
  const corr = (await g.parent.from('session_corrections').select('*')).data;
  assert.equal(corr.length, 1);
  assert.equal(corr[0].old_seconds, 10800);
});

test('7: Kinderkonto kann nichts freigeben und keine fremden Daten sehen', async () => {
  const f = await makeFamily('t7');
  const other = await makeFamily('t7b');
  const s = await sessionWithSeconds(f, 1200);
  await rejects(approve({ parent: f.child }, s, 1200), 'FORBIDDEN');
  await rejects(rpc(f.child, 'grant_bonus', { p_id: uuid(), p_child: f.childId, p_points: 1000, p_reason: 'selbst' }), 'FORBIDDEN');
  await rejects(rpc(f.child, 'set_reward_rules', { p_points_per_block: 1000, p_block_minutes: 1, p_grade_points: {} }), 'FORBIDDEN');
  // Admin-Funktionen sind für angemeldete Nutzer gar nicht aufrufbar
  const adm = await f.child.rpc('admin_register_member', { p_parent: f.childId, p_user: f.childId, p_role: 'parent', p_display_name: 'x', p_username: null });
  assert.ok(adm.error);
  // interne Funktionen nicht per API erreichbar
  const priv = await f.child.schema('lh_private').rpc('credit_time', { p_child: f.childId, p_seconds: 99999, p_session: null, p_reason: 'x' });
  assert.ok(priv.error);
  // direkte Tabellenänderungen werden abgewiesen
  const upd = await f.child.from('child_wallets').update({ balance: 99999 }).eq('child_id', f.childId).select();
  assert.ok(upd.error || (upd.data ?? []).length === 0);
  const ins = await f.child.from('ledger').insert({ family_id: f.familyId, child_id: f.childId, kind: 'bonus', points: 5000, affects_level: true, source_type: 'x', balance_after: 5000 });
  assert.ok(ins.error);
  const role = await f.child.from('members').update({ role: 'parent' }).eq('user_id', f.childId).select();
  assert.ok(role.error || (role.data ?? []).length === 0);
  const st = await f.child.from('sessions').update({ status: 'approved' }).eq('id', s).select();
  assert.ok(st.error || (st.data ?? []).length === 0);
  assert.equal((await overview(f)).balance, 0);
  const me = (await f.child.from('members').select('role').eq('user_id', f.childId)).data[0];
  assert.equal(me.role, 'child');
  // fremde Familie
  assert.equal((await f.child.from('sessions').select('id').eq('child_id', other.childId)).data.length, 0);
  assert.equal((await f.parent.from('exams').select('id').eq('child_id', other.childId)).data.length, 0);
  await rejects(rpc(f.parent, 'child_overview', { p_child: other.childId }), 'FORBIDDEN');
  const os = await sessionWithSeconds(other, 1200);
  await rejects(approve(f, os, 1200), 'FORBIDDEN');
  // nicht angemeldet: kein Zugriff
  const anon = client();
  assert.equal(((await anon.from('sessions').select('id')).data ?? []).length, 0);
  assert.ok((await anon.rpc('child_overview', { p_child: f.childId })).error);
  // Edge Function: Kind darf keine Konten anlegen
  const fn = await f.child.functions.invoke('family-admin', { body: { action: 'create_child', username: 'hacker' + Date.now() % 1e6, display_name: 'x', password: 'abcdefgh1' } });
  assert.ok(fn.error);
});

test('8: Foto-Nachweise: privater Speicher, max. 5, Duplikat-Hinweis, fehlender Upload erhält Entwurf', async () => {
  const f = await makeFamily('t8');
  const other = await makeFamily('t8b');
  const s = await sessionWithSeconds(f, 1200, { submit: false, noPhoto: false });
  const jpeg = Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex');
  const sha = (await import('node:crypto')).createHash('sha256').update(jpeg).digest('hex');
  const upload = async (c, fam, child, mime = 'image/jpeg') => {
    const id = uuid();
    const path = `${fam}/${child}/${id}.jpg`;
    const up = await c.storage.from('proofs').upload(path, jpeg, { contentType: mime });
    return { id, path, up };
  };
  // Registrieren ohne erfolgreichen Upload -> Fehler, Entwurf bleibt
  const ghost = uuid();
  await rejects(rpc(f.child, 'register_photo', { p_id: ghost, p_session: s, p_achievement: null, p_path: `${f.familyId}/${f.childId}/${ghost}.jpg`, p_sha256: sha, p_mime: 'image/jpeg', p_size: jpeg.length }), 'UPLOAD_MISSING');
  assert.equal((await f.child.from('sessions').select('status').eq('id', s)).data[0].status, 'draft');
  // Einreichen ohne Nachweis nicht möglich
  await rejects(rpc(f.child, 'session_submit', { p_session: s }), 'PROOF');
  const ids = [];
  for (let i = 0; i < 5; i++) {
    const u = await upload(f.child, f.familyId, f.childId);
    assert.equal(u.up.error, null, u.up.error?.message);
    const p = await rpc(f.child, 'register_photo', { p_id: u.id, p_session: s, p_achievement: null, p_path: u.path, p_sha256: sha, p_mime: 'image/jpeg', p_size: jpeg.length });
    // Wiederholung (Netzwerkfehler beim Antworten) erzeugt keinen zweiten Eintrag
    await rpc(f.child, 'register_photo', { p_id: u.id, p_session: s, p_achievement: null, p_path: u.path, p_sha256: sha, p_mime: 'image/jpeg', p_size: jpeg.length });
    ids.push(p);
  }
  assert.equal(ids[0].duplicate_of, null);
  assert.equal(ids[1].duplicate_of, ids[0].id, 'identische Datei wird als Hinweis markiert');
  const sixth = await upload(f.child, f.familyId, f.childId);
  await rejects(rpc(f.child, 'register_photo', { p_id: sixth.id, p_session: s, p_achievement: null, p_path: sixth.path, p_sha256: sha, p_mime: 'image/jpeg', p_size: jpeg.length }), 'LIMIT');
  // Kind kann vor Einreichen entfernen
  await rpc(f.child, 'remove_photo', { p_id: ids[4].id });
  await rpc(f.child, 'session_submit', { p_session: s });
  // nach Einreichen nicht mehr durch das Kind löschbar
  await rejects(rpc(f.child, 'remove_photo', { p_id: ids[3].id }), 'LOCKED');
  const del = await f.child.storage.from('proofs').remove([ids[3].path]);
  const still = await f.parent.storage.from('proofs').download(ids[3].path);
  assert.ok(still.data, 'Kind darf eingereichte Nachweise nicht im Speicher löschen');
  // Eltern sehen Fotos über kurzlebige signierte URL
  const signed = await f.parent.storage.from('proofs').createSignedUrl(ids[0].path, 60);
  assert.ok(signed.data?.signedUrl);
  // Fremde Familie: kein Lesen, kein Hochladen in fremde Ordner
  const foreign = await other.parent.storage.from('proofs').download(ids[0].path);
  assert.ok(foreign.error);
  const foreignSigned = await other.child.storage.from('proofs').createSignedUrl(ids[0].path, 60);
  assert.ok(foreignSigned.error);
  const intrude = await upload(other.child, f.familyId, f.childId);
  assert.ok(intrude.up.error);
  // Öffentliche URL funktioniert nicht (privater Bucket)
  const pub = f.child.storage.from('proofs').getPublicUrl(ids[0].path).data.publicUrl;
  assert.notEqual((await fetch(pub)).status, 200);
  // falscher Dateityp wird serverseitig abgewiesen
  const bad = await f.child.storage.from('proofs').upload(`${f.familyId}/${f.childId}/${uuid()}.jpg`, Buffer.from('hello'), { contentType: 'text/html' });
  assert.ok(bad.error);
  // Eltern löschen Foto – Buchung bleibt
  await approve(f, s, 1200);
  await rpc(f.parent, 'remove_photo', { p_id: ids[0].id });
  assert.equal((await overview(f)).balance, 25);
  void del;
});

test('10/11: zehn Starttermine mit Leistungsart und Lernbeginn; erneuter Start legt nichts doppelt an', async () => {
  const f = await makeFamily('t11');
  const exams = (await f.child.from('exams').select('*, subjects(code)').order('exam_date')).data;
  const expected = [
    ['2026-12-10', 'BIOUB', 'test', 'Test', '2026-12-03'],
    ['2027-01-13', 'GWB', 'test', 'Test', '2027-01-06'],
    ['2027-01-22', 'M', 'schularbeit', 'Schularbeit', '2027-01-15'],
    ['2027-01-29', 'D', 'schularbeit', 'Schularbeit 2', '2027-01-22'],
    ['2027-04-02', 'M', 'schularbeit', 'Schularbeit', '2027-03-26'],
    ['2027-04-06', 'E', 'schularbeit', 'Schularbeit 2', '2027-03-30'],
    ['2027-04-16', 'D', 'schularbeit', 'Schularbeit 3', '2027-04-09'],
    ['2027-06-03', 'E', 'schularbeit', 'Schularbeit 3', '2027-05-27'],
    ['2027-06-11', 'D', 'schularbeit', 'Schularbeit 4', '2027-06-04'],
    ['2027-06-18', 'M', 'schularbeit', 'Schularbeit', '2027-06-11'],
  ];
  assert.equal(exams.length, 10);
  const { rows } = await db().query(`select e.id, e.exam_date::text d, e.exam_date - coalesce(e.lead_days, f.default_lead_days) as start
                                     from exams e join families f on f.id=e.family_id where e.child_id=$1 order by e.exam_date`, [f.childId]);
  exams.forEach((e, i) => {
    assert.deepEqual([e.exam_date, e.subjects.code, e.kind, e.title], expected[i].slice(0, 4));
    assert.equal(e.exam_time, null);
    assert.equal(e.topics, null);
    const st = rows[i].start; const iso = `${st.getFullYear()}-${String(st.getMonth() + 1).padStart(2, '0')}-${String(st.getDate()).padStart(2, '0')}`;
    assert.equal(iso, expected[i][4]);
  });
  // "Neustart/Bereitstellung": Seed erneut ausführen -> keine Duplikate, Änderungen bleiben
  await rpc(f.parent, 'upsert_exam', { p_id: exams[1].id, p_child: f.childId, p_subject: f.subj.GWB, p_kind: 'test', p_title: 'Test', p_exam_date: '2027-01-13', p_exam_time: '08:00', p_topics: 'Kontinente', p_lead_days: null, p_status: 'planned', p_source: 'Manuell (Eltern)' });
  await db().query('update families set exams_seeded_at = null where id=$1', [f.familyId]);
  await db().query('select lh_private.seed_initial_exams($1)', [f.childId]);
  const again = (await f.child.from('exams').select('*').order('exam_date')).data;
  assert.equal(again.length, 10);
  assert.equal(again[1].topics, 'Kontinente');
});

test('12/13: Vorlauf 7 → 14 Tage (GWB: 06.01. → 30.12.2026), keine rückwirkenden Aufgaben', async () => {
  const f = await makeFamily('t12');
  const gwb = (await f.child.from('exams').select('*').eq('exam_date', '2027-01-13')).data[0];
  let tasks = (await f.child.from('exam_tasks').select('*').eq('exam_id', gwb.id).order('due_date')).data;
  assert.equal(tasks[0].due_date, '2027-01-06');
  assert.deepEqual(tasks.map((t) => t.due_date), ['2027-01-06', '2027-01-08', '2027-01-10', '2027-01-12']);
  await rpc(f.parent, 'upsert_exam', { p_id: gwb.id, p_child: f.childId, p_subject: gwb.subject_id, p_kind: 'test', p_title: 'Test', p_exam_date: '2027-01-13', p_exam_time: null, p_topics: null, p_lead_days: 14, p_status: 'planned', p_source: null });
  tasks = (await f.child.from('exam_tasks').select('*').eq('exam_id', gwb.id).order('due_date')).data;
  assert.equal(tasks[0].due_date, '2026-12-30');
  // Datumsrechnung über Sommerzeitwechsel (28.03.2027): Englisch-SA 06.04. mit 14 Tagen -> 23.03.
  const { rows } = await db().query(`select ('2027-04-06'::date - 14)::text a, ('2027-04-02'::date - 7)::text b`);
  assert.equal(rows[0].a, '2027-03-23');
  assert.equal(rows[0].b, '2027-03-26');
  // Neu angelegte Prüfung innerhalb der Vorlaufzeit: Vorbereitung ab heute, keine vergangenen Aufgaben
  const { rows: tr } = await db().query('select lh_private.today()::text t');
  const today = tr[0].t;
  const plus5 = new Date(Date.parse(today + 'T00:00:00Z') + 5 * 864e5).toISOString().slice(0, 10);
  const ex = await rpc(f.parent, 'upsert_exam', { p_id: null, p_child: f.childId, p_subject: f.subj.BIOUB, p_kind: 'test', p_title: 'Nachtest', p_exam_date: plus5, p_exam_time: null, p_topics: null, p_lead_days: null, p_status: 'planned', p_source: null });
  const nt = (await f.child.from('exam_tasks').select('*').eq('exam_id', ex.id).order('due_date')).data;
  assert.ok(nt.length > 0);
  assert.ok(nt.every((t) => t.due_date >= today), 'keine rückwirkend offenen Aufgaben');
  assert.equal(nt[0].due_date, today); // 5 Tage vorher = heute
  // Seed-Bio (10.12.2026): keine Aufgabe vor dem Anlagetag
  const bio = (await f.child.from('exams').select('*').eq('exam_date', '2026-12-10')).data[0];
  const bt = (await f.child.from('exam_tasks').select('due_date').eq('exam_id', bio.id)).data;
  assert.ok(bt.every((t) => t.due_date >= bio.created_on));
});

test('14/15: Verschiebung erhält bestätigte Einheiten; Abhaken erzeugt keine Punkte', async () => {
  const f = await makeFamily('t14');
  const d = (await f.child.from('exams').select('*').eq('exam_date', '2027-01-29')).data[0];
  const tasks = (await f.child.from('exam_tasks').select('*').eq('exam_id', d.id).order('due_date')).data;
  // Abhaken ohne Lernzeit -> keine Gutschrift
  await rpc(f.child, 'set_task_done', { p_id: tasks[0].id, p_done: true });
  assert.equal((await overview(f)).balance, 0);
  assert.equal((await f.parent.from('ledger').select('id')).data.length, 0);
  await rpc(f.child, 'set_task_done', { p_id: tasks[0].id, p_done: false });
  // Einheit zur Aufgabe
  const id = uuid();
  await rpc(f.child, 'session_start', { p_id: id, p_event_id: uuid(), p_subject: f.subj.D, p_goal: 'Aufsatz üben', p_exam: d.id, p_task: tasks[1].id });
  await rpc(f.child, 'session_event', { p_session: id, p_event_id: uuid(), p_kind: 'stop' });
  await db().query(`update session_events set at = now() - case kind when 'start' then interval '41 min' else interval '1 min' end where session_id=$1`, [id]);
  await db().query(`update sessions set measured_seconds = 2400 where id=$1`, [id]);
  await rpc(f.child, 'session_update', { p_session: id, p_subject: f.subj.D, p_goal: 'Aufsatz üben', p_exam: d.id, p_task: tasks[1].id, p_note: 'Einleitungen', p_no_photo: true, p_no_photo_desc: 'Am Laptop geschrieben' });
  await rpc(f.child, 'session_submit', { p_session: id });
  await approve(f, id, 2400);
  await rejects(approve(f, id, 2400), 'ALREADY');
  assert.equal((await overview(f)).balance, 50);
  assert.ok((await f.child.from('exam_tasks').select('done_at').eq('id', tasks[1].id)).data[0].done_at);
  // Termin verschieben
  await rpc(f.parent, 'upsert_exam', { p_id: d.id, p_child: f.childId, p_subject: d.subject_id, p_kind: d.kind, p_title: d.title, p_exam_date: '2027-02-05', p_exam_time: null, p_topics: null, p_lead_days: null, p_status: 'planned', p_source: 'Manuell (Eltern)' });
  const ov = await rpc(f.child, 'exam_overview', { p_exam: d.id });
  assert.equal(ov.confirmed_seconds, 2400);
  assert.equal(ov.sessions.length, 1);
  const open = ov.tasks.filter((t) => !t.done_at && !t.hidden).map((t) => t.due_date);
  assert.ok(open.includes('2027-01-29') && open.includes('2027-02-04'), JSON.stringify(open));
  assert.ok(ov.tasks.some((t) => t.id === tasks[1].id && t.done_at), 'erledigte Aufgabe bleibt');
  assert.equal((await overview(f)).balance, 50);
  // Absage: Lernen bleibt belohnt
  await rpc(f.parent, 'upsert_exam', { p_id: d.id, p_child: f.childId, p_subject: d.subject_id, p_kind: d.kind, p_title: d.title, p_exam_date: '2027-02-05', p_exam_time: null, p_topics: null, p_lead_days: null, p_status: 'cancelled', p_source: null });
  const ov2 = await rpc(f.child, 'exam_overview', { p_exam: d.id });
  assert.equal(ov2.tasks.filter((t) => !t.done_at && !t.hidden).length, 0);
  assert.equal((await overview(f)).balance, 50);
  // Ergebnis am Termin: nur einmal
  await achievement(f, 'schularbeit', 2, { title: d.title, exam: d.id, subject: 'D', date: '2026-12-01' });
  await rejects(achievement(f, 'schularbeit', 2, { title: d.title, exam: d.id, subject: 'D', date: '2026-12-01' }), 'DUPLICATE');
});

test('Regeländerungen verringern nichts rückwirkend', async () => {
  const f = await makeFamily('rules');
  const s = await sessionWithSeconds(f, 1140); // 19 min Rest
  await approve(f, s, 1140);
  const a = await achievement(f, 'schularbeit', 1); // Zusage 2000
  const worse = { schularbeit: [1000, 500, 250, 0, 0], test: [250, 100, 50, 0, 0], portfolio: [500, 250, 100, 0, 0], referat: [500, 250, 100, 0, 0] };
  await rpc(f.parent, 'set_reward_rules', { p_points_per_block: 20, p_block_minutes: 20, p_grade_points: worse });
  await rpc(f.parent, 'approve_achievement', { p_id: a, p_points: null, p_reason: null, p_ack_duplicate: false });
  assert.equal((await overview(f)).balance, 2000, 'zugesagte Notenbelohnung bleibt');
  // Restzeit 19 min wird zum alten Satz (25) vollendet
  const s2 = await sessionWithSeconds(f, 60);
  await approve(f, s2, 60);
  assert.equal((await overview(f)).balance, 2025);
  // neue Zeit zum neuen Satz
  const s3 = await sessionWithSeconds(f, 1200);
  await approve(f, s3, 1200);
  assert.equal((await overview(f)).balance, 2045);
  // Verbesserung: Restzeit wird übernommen
  const s4 = await sessionWithSeconds(f, 600);
  await approve(f, s4, 600);
  await rpc(f.parent, 'set_reward_rules', { p_points_per_block: 25, p_block_minutes: 10, p_grade_points: worse });
  assert.equal((await overview(f)).balance, 2070, 'volle 10 min sofort zum neuen Satz');
  // ungültige Regeln abgelehnt
  await rejects(rpc(f.parent, 'set_reward_rules', { p_points_per_block: 0, p_block_minutes: 20, p_grade_points: worse }));
});

test('Unbenotetes Referat, Gegenbuchung, Monatsübersicht', async () => {
  const f = await makeFamily('misc');
  const a = await achievement(f, 'referat', null, { ungraded: true, title: 'Referat Vulkane' });
  await rejects(rpc(f.parent, 'approve_achievement', { p_id: a, p_points: null, p_reason: null, p_ack_duplicate: false }), 'POINTS_REQUIRED');
  await rpc(f.parent, 'approve_achievement', { p_id: a, p_points: 700, p_reason: 'Sehr gut vorbereitet', p_ack_duplicate: false });
  assert.equal((await overview(f)).balance, 700);
  const bonus = await rpc(f.parent, 'grant_bonus', { p_id: uuid(), p_child: f.childId, p_points: 300, p_reason: 'Versehen' });
  const corrId = uuid();
  await rpc(f.parent, 'reverse_ledger', { p_id: corrId, p_entry: bonus.id, p_points: 300, p_reason: 'Doppelt erfasst' });
  await rpc(f.parent, 'reverse_ledger', { p_id: corrId, p_entry: bonus.id, p_points: 300, p_reason: 'Doppelt erfasst' });
  await rejects(rpc(f.parent, 'reverse_ledger', { p_id: uuid(), p_entry: bonus.id, p_points: 1, p_reason: 'nochmal' }));
  const o = await overview(f);
  assert.equal(o.balance, 700);
  assert.equal(o.lifetime_points, 700);
  const { rows } = await db().query(`select extract(year from now() at time zone 'Europe/Vienna')::int y, extract(month from now() at time zone 'Europe/Vienna')::int m`);
  const mo = await rpc(f.parent, 'monthly_overview', { p_year: rows[0].y, p_month: rows[0].m });
  const c = mo.children[0];
  const dec = await rpc(f.parent, 'monthly_overview', { p_year: 2026, p_month: 12 });
  assert.equal(dec.period_from, '2026-12-01');
  assert.equal(dec.period_to, '2026-12-31');
  const feb = await rpc(f.parent, 'monthly_overview', { p_year: 2027, p_month: 2 });
  assert.equal(feb.period_to, '2027-02-28');
  assert.equal(c.earned_points, 700);
  assert.equal(c.open_obligation_now, 700);
  await rejects(rpc(f.child, 'monthly_overview', { p_year: rows[0].y, p_month: rows[0].m }), 'FORBIDDEN');
  void env;
});
