// Testhilfen für die lokale Supabase-Instanz (npx supabase start)
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';
import { randomUUID } from 'node:crypto';
import { execSync } from 'node:child_process';

let status;
export function env() {
  if (!status) status = JSON.parse(execSync('npx supabase status -o json', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
  return status;
}
export const uuid = () => randomUUID();

export function client() {
  const e = env();
  return createClient(e.API_URL, e.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
}

let pool;
export function db() {
  if (!pool) pool = new pg.Pool({ connectionString: env().DB_URL, max: 4 });
  return pool;
}
export async function closeDb() { if (pool) await pool.end(); pool = null; }

export async function rpc(c, fn, args = {}) {
  const { data, error } = await c.rpc(fn, args);
  if (error) { const e = new Error(error.message); e.hint = error.hint; e.code = error.code; e.details = error.details; throw e; }
  return data;
}

/** Neue Familie mit Elternteil und Kind */
export async function makeFamily(tag = 'f') {
  const parent = client();
  const email = `p_${tag}_${Date.now()}_${Math.floor(Math.random() * 1e6)}@example.com`;
  const su = await parent.auth.signUp({ email, password: 'Passwort-123' });
  if (su.error) throw su.error;
  const fam = await rpc(parent, 'create_family', { p_family_name: 'Familie ' + tag, p_display_name: 'Mama' });
  const username = `k${tag}${Date.now() % 1e8}${Math.floor(Math.random() * 1000)}`.toLowerCase().slice(0, 24);
  const res = await parent.functions.invoke('family-admin', { body: { action: 'create_child', username, display_name: 'Max', password: 'Kind-Passwort-1' } });
  if (res.error) { const body = await res.error.context?.text?.(); throw new Error('create_child: ' + res.error.message + ' ' + body); }
  const child = client();
  const si = await child.auth.signInWithPassword({ email: `${username}@kinder.lernheld.invalid`, password: 'Kind-Passwort-1' });
  if (si.error) throw si.error;
  const subjects = (await parent.from('subjects').select('*')).data;
  const subj = Object.fromEntries(subjects.map((s) => [s.code, s.id]));
  return { parent, child, childId: res.data.user_id, familyId: fam.family.id, subj, username };
}

/** Lerneinheit mit vorgegebener aktiver Dauer: läuft über den echten Ablauf, Zeiten werden in der DB verschoben */
export async function sessionWithSeconds(f, seconds, { subject = 'M', submit = true, noPhoto = true, startAt } = {}) {
  const id = uuid();
  await rpc(f.child, 'session_start', { p_id: id, p_event_id: uuid(), p_subject: f.subj[subject], p_goal: 'Brüche üben', p_exam: null, p_task: null });
  await rpc(f.child, 'session_event', { p_session: id, p_event_id: uuid(), p_kind: 'stop' });
  const start = startAt ? new Date(startAt) : new Date(Date.now() - seconds * 1000 - 5000);
  const end = new Date(start.getTime() + seconds * 1000);
  await db().query(`update session_events set at = case kind when 'start' then $2::timestamptz else $3::timestamptz end where session_id = $1`, [id, start.toISOString(), end.toISOString()]);
  await db().query(`update sessions set started_at=$2, ended_at=$3, measured_seconds=$4, learn_date=($2::timestamptz at time zone 'Europe/Vienna')::date where id=$1`, [id, start.toISOString(), end.toISOString(), seconds]);
  if (noPhoto) await rpc(f.child, 'session_update', { p_session: id, p_subject: f.subj[subject], p_goal: 'Brüche üben', p_exam: null, p_task: null, p_note: null, p_no_photo: true, p_no_photo_desc: 'Mündlich abgefragt' });
  if (submit) await rpc(f.child, 'session_submit', { p_session: id });
  return id;
}

export async function approve(f, id, seconds, extra = {}) {
  return rpc(f.parent, 'approve_session', { p_session: id, p_confirmed_seconds: seconds, p_correction_reason: extra.reason ?? null, p_ack_flags: extra.ack ?? true });
}

export async function overview(f) { return rpc(f.parent, 'child_overview', { p_child: f.childId }); }
