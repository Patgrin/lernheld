-- Lernheld – serverseitige Aktionen (RPC). Jede Funktion prüft Rolle, Familie und Status selbst.

-- ---------------------------------------------------------------------------
-- Konto & Familie
-- ---------------------------------------------------------------------------

create or replace function public.whoami() returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('member', to_jsonb(m), 'family', to_jsonb(f), 'server_now', now())
  from public.members m join public.families f on f.id = m.family_id
  where m.user_id = auth.uid()
$$;

create or replace function public.server_now() returns timestamptz
language sql stable as $$ select now() $$;

-- Erster Schritt für Eltern: Familie anlegen (nur wer noch keiner Familie angehört).
create or replace function public.create_family(p_family_name text, p_display_name text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid; v_rule uuid;
begin
  if auth.uid() is null then perform lh_private.fail('Nicht angemeldet.', 'FORBIDDEN'); end if;
  if exists (select 1 from public.members where user_id = auth.uid()) then
    perform lh_private.fail('Dieses Konto gehört bereits zu einer Familie.', 'EXISTS');
  end if;
  insert into public.families (name) values (trim(p_family_name)) returning id into v_family;
  insert into public.members (user_id, family_id, role, display_name) values (auth.uid(), v_family, 'parent', trim(p_display_name));
  insert into public.reward_rules (family_id, version, time_points_per_block, time_block_seconds, grade_points, created_by)
  values (v_family, 1, 25, 1200, jsonb_build_object(
      'schularbeit', jsonb_build_array(2000, 1000, 500, 0, 0),
      'test',        jsonb_build_array(500, 250, 150, 0, 0),
      'portfolio',   jsonb_build_array(1000, 500, 250, 0, 0),
      'referat',     jsonb_build_array(1000, 500, 250, 0, 0)), auth.uid())
  returning id into v_rule;
  insert into public.subjects (family_id, code, name, color, sort) values
    (v_family, 'M', 'Mathematik', '#4f7cff', 10),
    (v_family, 'D', 'Deutsch', '#ff7a59', 20),
    (v_family, 'E', 'Englisch', '#20b486', 30),
    (v_family, 'BIOUB', 'Biologie und Umweltbildung', '#7cb518', 40),
    (v_family, 'GWB', 'Geographie und wirtschaftliche Bildung', '#c77dff', 50);
  return public.whoami();
end $$;

-- Nur für die Edge Function (Service-Rolle): Mitglied nach Anlage des Auth-Kontos eintragen.
create or replace function public.admin_register_member(p_parent uuid, p_user uuid, p_role text, p_display_name text, p_username text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid;
begin
  select family_id into v_family from public.members where user_id = p_parent and role = 'parent';
  if v_family is null then perform lh_private.fail('Nur für Eltern erlaubt.', 'FORBIDDEN'); end if;
  insert into public.members (user_id, family_id, role, display_name, username)
  values (p_user, v_family, p_role, trim(p_display_name), case when p_role = 'child' then p_username end);
  if p_role = 'child' then
    insert into public.child_wallets (child_id, family_id, bank_rule_id)
    values (p_user, v_family, (lh_private.current_rule(v_family)).id);
    perform lh_private.seed_initial_exams(p_user);
  end if;
  return jsonb_build_object('user_id', p_user, 'family_id', v_family);
end $$;

create or replace function public.admin_assert_parent(p_parent uuid, p_child uuid default null) returns uuid
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid;
begin
  select family_id into v_family from public.members where user_id = p_parent and role = 'parent';
  if v_family is null then perform lh_private.fail('Nur für Eltern erlaubt.', 'FORBIDDEN'); end if;
  if p_child is not null and not exists (select 1 from public.members where user_id = p_child and family_id = v_family and role = 'child') then
    perform lh_private.fail('Dieses Kinderkonto gehört nicht zu deiner Familie.', 'FORBIDDEN');
  end if;
  return v_family;
end $$;

create or replace function public.update_family_settings(p_default_lead_days int, p_long_session_minutes int, p_pause_hint_minutes int)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid := lh_private.require_parent(); v_old int; e record;
begin
  select default_lead_days into v_old from public.families where id = v_family for update;
  update public.families set default_lead_days = p_default_lead_days,
    long_session_seconds = p_long_session_minutes * 60, pause_hint_minutes = p_pause_hint_minutes
  where id = v_family;
  if v_old <> p_default_lead_days then
    for e in select id from public.exams where family_id = v_family and lead_days is null loop
      perform lh_private.regenerate_tasks(e.id);
    end loop;
  end if;
  return public.whoami();
end $$;

-- Neue Regelversion. Bereits bestätigte Zeit und Restzeit werden nie schlechter bewertet.
-- Es gibt bewusst keine Einstellung für Obergrenzen.
create or replace function public.set_reward_rules(p_points_per_block int, p_block_minutes int, p_grade_points jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_family uuid := lh_private.require_parent();
  old_r public.reward_rules; new_r public.reward_rules; w record; lg record; lr public.reward_rules;
  k text; v_blocks int;
begin
  if p_points_per_block < 1 or p_block_minutes < 1 then perform lh_private.fail('Ungültiger Vergütungssatz.'); end if;
  foreach k in array array['schularbeit', 'test', 'portfolio', 'referat'] loop
    if jsonb_typeof(p_grade_points -> k) <> 'array' or jsonb_array_length(p_grade_points -> k) <> 5
       or exists (select 1 from jsonb_array_elements(p_grade_points -> k) x where jsonb_typeof(x) <> 'number' or x::text::numeric < 0 or x::text::numeric <> floor(x::text::numeric)) then
      perform lh_private.fail('Notenpunkte unvollständig: ' || k);
    end if;
  end loop;
  perform 1 from public.families where id = v_family for update;
  old_r := lh_private.current_rule(v_family);
  insert into public.reward_rules (family_id, version, time_points_per_block, time_block_seconds, grade_points, created_by)
  values (v_family, old_r.version + 1, p_points_per_block, p_block_minutes * 60, p_grade_points, auth.uid())
  returning * into new_r;

  for w in select * from public.child_wallets where family_id = v_family for update loop
    -- ältere Restzeiten, deren Satz nicht besser ist als der neue, in die laufende Bank übernehmen
    for lg in select * from public.time_bank_legacy where child_id = w.child_id loop
      select * into lr from public.reward_rules where id = lg.rule_id;
      if new_r.time_points_per_block::bigint * lr.time_block_seconds >= lr.time_points_per_block::bigint * new_r.time_block_seconds then
        update public.child_wallets set bank_seconds = bank_seconds + lg.seconds where child_id = w.child_id;
        delete from public.time_bank_legacy where id = lg.id;
      end if;
    end loop;
    select * into lr from public.reward_rules where id = w.bank_rule_id;
    if new_r.time_points_per_block::bigint * lr.time_block_seconds >= lr.time_points_per_block::bigint * new_r.time_block_seconds then
      update public.child_wallets set bank_rule_id = new_r.id where child_id = w.child_id;
    else
      if w.bank_seconds > 0 then
        insert into public.time_bank_legacy (child_id, family_id, rule_id, seconds) values (w.child_id, v_family, lr.id, w.bank_seconds);
      end if;
      update public.child_wallets set bank_seconds = 0, bank_rule_id = new_r.id where child_id = w.child_id;
    end if;
    -- volle Blöcke nach Übernahme sofort gutschreiben
    if (select bank_seconds from public.child_wallets where child_id = w.child_id) >= new_r.time_block_seconds then
      perform lh_private.credit_time(w.child_id, 0, null, 'Restzeit nach Regeländerung');
    end if;
  end loop;
  return to_jsonb(new_r);
end $$;

create or replace function public.upsert_subject(p_id uuid, p_code text, p_name text, p_color text, p_archived boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid := lh_private.require_parent(); r public.subjects;
begin
  if p_id is null then
    insert into public.subjects (family_id, code, name, color, archived) values (v_family, upper(trim(p_code)), trim(p_name), p_color, coalesce(p_archived, false))
    returning * into r;
  else
    update public.subjects set code = upper(trim(p_code)), name = trim(p_name), color = p_color, archived = coalesce(p_archived, false)
    where id = p_id and family_id = v_family returning * into r;
    if r.id is null then perform lh_private.fail('Fach nicht gefunden.'); end if;
  end if;
  return to_jsonb(r);
end $$;

-- ---------------------------------------------------------------------------
-- Prüfungskalender
-- ---------------------------------------------------------------------------

create or replace function public.upsert_exam(
  p_id uuid, p_child uuid, p_subject uuid, p_kind text, p_title text, p_exam_date date,
  p_exam_time time, p_topics text, p_lead_days int, p_status text, p_source text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid := lh_private.require_parent_of(p_child); e public.exams; v_old date; v_delta int;
begin
  if not exists (select 1 from public.subjects where id = p_subject and family_id = v_family) then
    perform lh_private.fail('Fach nicht gefunden.');
  end if;
  if p_id is null or not exists (select 1 from public.exams where id = p_id) then
    insert into public.exams (id, family_id, child_id, subject_id, kind, title, exam_date, exam_time, topics, lead_days,
                              status, created_on, source, updated_by)
    values (coalesce(p_id, gen_random_uuid()), v_family, p_child, p_subject, p_kind, trim(p_title), p_exam_date, p_exam_time,
            nullif(trim(p_topics), ''), p_lead_days, coalesce(p_status, 'planned'), lh_private.today(),
            coalesce(nullif(trim(p_source), ''), 'Manuell (Eltern)'), auth.uid())
    returning * into e;
  else
    select exam_date into v_old from public.exams where id = p_id and family_id = v_family for update;
    if v_old is null then perform lh_private.fail('Termin nicht gefunden.'); end if;
    update public.exams set child_id = p_child, subject_id = p_subject, kind = p_kind, title = trim(p_title),
      exam_date = p_exam_date, exam_time = p_exam_time, topics = nullif(trim(p_topics), ''), lead_days = p_lead_days,
      status = coalesce(p_status, status), source = coalesce(nullif(trim(p_source), ''), 'Manuell (Eltern)'),
      updated_at = now(), updated_by = auth.uid()
    where id = p_id returning * into e;
    -- Verschiebung: eigene, noch offene künftige Aufgaben mitverschieben (nicht in die Vergangenheit)
    v_delta := p_exam_date - v_old;
    if v_delta <> 0 then
      update public.exam_tasks set due_date = greatest(due_date + v_delta, lh_private.today())
      where exam_id = p_id and custom and done_at is null and due_date >= lh_private.today();
    end if;
  end if;
  perform lh_private.regenerate_tasks(e.id);
  update public.families set exams_updated_at = now(), exams_update_source = coalesce(nullif(trim(p_source), ''), 'Manuell (Eltern)')
  where id = v_family;
  return to_jsonb(e);
end $$;

create or replace function public.delete_exam(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid := lh_private.require_parent();
begin
  if exists (select 1 from public.sessions where exam_id = p_id and status not in ('discarded'))
     or exists (select 1 from public.achievements where exam_id = p_id) then
    perform lh_private.fail('Mit diesem Termin sind bereits Lerneinheiten oder Ergebnisse verknüpft. Bitte stattdessen als abgesagt markieren.', 'IN_USE');
  end if;
  delete from public.exams where id = p_id and family_id = v_family;
end $$;

-- Aufgabe anlegen/ändern – Kind (eigene Termine) und Eltern. Abhaken erzeugt nie Punkte.
create or replace function public.upsert_task(p_id uuid, p_exam uuid, p_due date, p_title text, p_minutes int)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare e public.exams; t public.exam_tasks;
begin
  select * into e from public.exams where id = p_exam;
  if e.id is null then perform lh_private.fail('Termin nicht gefunden.'); end if;
  perform lh_private.require_child_or_parent(e.child_id);
  if p_due < lh_private.today() then perform lh_private.fail('Aufgaben können nicht in die Vergangenheit gelegt werden.'); end if;
  if p_id is null or not exists (select 1 from public.exam_tasks where id = p_id) then
    insert into public.exam_tasks (id, exam_id, family_id, child_id, due_date, title, minutes, custom)
    values (coalesce(p_id, gen_random_uuid()), p_exam, e.family_id, e.child_id, p_due, trim(p_title), p_minutes, true)
    returning * into t;
  else
    update public.exam_tasks set due_date = p_due, title = trim(p_title), minutes = p_minutes, custom = true
    where id = p_id and exam_id = p_exam and done_at is null returning * into t;
    if t.id is null then perform lh_private.fail('Erledigte Aufgaben können nicht mehr geändert werden.'); end if;
  end if;
  return to_jsonb(t);
end $$;

create or replace function public.delete_task(p_id uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.exam_tasks;
begin
  select * into t from public.exam_tasks where id = p_id;
  if t.id is null then return; end if;
  perform lh_private.require_child_or_parent(t.child_id);
  if t.done_at is not null then perform lh_private.fail('Erledigte Aufgaben bleiben erhalten.'); end if;
  -- Entfernte Vorschläge werden nur ausgeblendet, damit eine Neuplanung sie nicht wieder anlegt.
  if t.step is not null then
    update public.exam_tasks set hidden = true, custom = true where id = p_id;
  else
    delete from public.exam_tasks where id = p_id;
  end if;
end $$;

create or replace function public.set_task_done(p_id uuid, p_done boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare t public.exam_tasks;
begin
  select * into t from public.exam_tasks where id = p_id;
  if t.id is null then perform lh_private.fail('Aufgabe nicht gefunden.'); end if;
  perform lh_private.require_child_or_parent(t.child_id);
  update public.exam_tasks set done_at = case when p_done then coalesce(done_at, now()) else null end,
    done_session_id = case when p_done then done_session_id else null end
  where id = p_id returning * into t;
  return to_jsonb(t);
end $$;

-- ---------------------------------------------------------------------------
-- Lerneinheiten (Timer)
-- ---------------------------------------------------------------------------

create or replace function lh_private.session_json(p_id uuid) returns jsonb
language sql stable as $$
  select to_jsonb(s) || jsonb_build_object(
    'active_seconds', lh_private.active_seconds(s.id),
    'events', coalesce((select jsonb_agg(jsonb_build_object('id', e.id, 'kind', e.kind, 'at', e.at, 'offline', e.offline) order by e.at, e.seq)
                        from public.session_events e where e.session_id = s.id), '[]'::jsonb),
    'server_now', now())
  from public.sessions s where s.id = p_id
$$;

-- Ermittelt den maßgeblichen Zeitpunkt. Online: Serverzeit. Offline: Gerätezeit, geprüft und gekennzeichnet.
create or replace function lh_private.event_time(p_session uuid, p_client_at timestamptz, p_offline boolean, out v_at timestamptz, out v_flag text)
language plpgsql stable as $$
declare v_last timestamptz;
begin
  v_flag := null;
  if not coalesce(p_offline, false) or p_client_at is null then v_at := now(); return; end if;
  select max(at) into v_last from public.session_events where session_id = p_session;
  v_at := p_client_at; v_flag := 'offline';
  if p_client_at > now() + interval '1 minute' or (v_last is not null and p_client_at < v_last)
     or p_client_at < now() - interval '14 days' then
    v_flag := 'conflict';
    v_at := greatest(coalesce(v_last, '-infinity'::timestamptz), least(p_client_at, now()));
    if v_at = '-infinity'::timestamptz then v_at := now(); end if;
  end if;
end $$;

create or replace function public.session_start(
  p_id uuid, p_event_id uuid, p_subject uuid, p_goal text, p_exam uuid, p_task uuid,
  p_client_at timestamptz default null, p_offline boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); v_active uuid; t record; v_flags text[] := '{}';
begin
  if exists (select 1 from public.sessions where id = p_id) then
    if (select child_id from public.sessions where id = p_id) <> m.user_id then perform lh_private.fail('Kein Zugriff.', 'FORBIDDEN'); end if;
    return lh_private.session_json(p_id);  -- Wiederholung: idempotent
  end if;
  select id into v_active from public.sessions where child_id = m.user_id and status in ('running', 'paused');
  if v_active is not null then
    raise exception using errcode = 'P0001', message = 'Es läuft bereits eine Lerneinheit.', hint = 'ACTIVE_EXISTS', detail = v_active::text;
  end if;
  if not exists (select 1 from public.subjects where id = p_subject and family_id = m.family_id and not archived) then
    perform lh_private.fail('Bitte ein Fach wählen.');
  end if;
  if p_exam is not null and not exists (select 1 from public.exams where id = p_exam and child_id = m.user_id) then
    perform lh_private.fail('Termin nicht gefunden.');
  end if;
  if p_task is not null and not exists (select 1 from public.exam_tasks where id = p_task and child_id = m.user_id and (p_exam is null or exam_id = p_exam)) then
    perform lh_private.fail('Lernaufgabe nicht gefunden.');
  end if;
  select * into t from lh_private.event_time(null, p_client_at, p_offline);
  if t.v_flag is not null then v_flags := array[t.v_flag]; end if;
  begin
    insert into public.sessions (id, family_id, child_id, subject_id, goal, exam_id, task_id, status, started_at, learn_date, flags)
    values (p_id, m.family_id, m.user_id, p_subject, trim(p_goal), p_exam, p_task, 'running', t.v_at,
            (t.v_at at time zone 'Europe/Vienna')::date, v_flags);
  exception when unique_violation then
    select id into v_active from public.sessions where child_id = m.user_id and status in ('running', 'paused');
    raise exception using errcode = 'P0001', message = 'Es läuft bereits eine Lerneinheit.', hint = 'ACTIVE_EXISTS', detail = coalesce(v_active::text, '');
  end;
  insert into public.session_events (id, session_id, kind, at, client_at, offline)
  values (p_event_id, p_id, 'start', t.v_at, p_client_at, coalesce(p_offline, false));
  return lh_private.session_json(p_id);
end $$;

create or replace function public.session_event(
  p_session uuid, p_event_id uuid, p_kind text, p_client_at timestamptz default null, p_offline boolean default false
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); s public.sessions; t record; v_next text;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.id is null or s.child_id <> m.user_id then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
  if exists (select 1 from public.session_events where id = p_event_id) then
    return lh_private.session_json(p_session);  -- schon verarbeitet
  end if;
  v_next := case
    when p_kind = 'pause'  and s.status = 'running' then 'paused'
    when p_kind = 'resume' and s.status = 'paused' then 'running'
    when p_kind = 'stop'   and s.status in ('running', 'paused') then 'draft'
  end;
  if v_next is null then
    perform lh_private.fail('Diese Aktion passt nicht zum aktuellen Stand der Lerneinheit.', 'STATE');
  end if;
  select * into t from lh_private.event_time(p_session, p_client_at, p_offline);
  insert into public.session_events (id, session_id, kind, at, client_at, offline)
  values (p_event_id, p_session, p_kind, t.v_at, p_client_at, coalesce(p_offline, false));
  update public.sessions set status = v_next, updated_at = now(),
    flags = case when t.v_flag is not null and not (t.v_flag = any(flags)) then flags || t.v_flag else flags end,
    ended_at = case when p_kind = 'stop' then t.v_at else ended_at end
  where id = p_session;
  if p_kind = 'stop' then
    update public.sessions set measured_seconds = lh_private.active_seconds(p_session) where id = p_session;
  end if;
  return lh_private.session_json(p_session);
end $$;

create or replace function public.session_update(
  p_session uuid, p_subject uuid, p_goal text, p_exam uuid, p_task uuid, p_note text, p_no_photo boolean, p_no_photo_desc text
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); s public.sessions;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.id is null or s.child_id <> m.user_id then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
  if s.status not in ('running', 'paused', 'draft', 'query') then
    perform lh_private.fail('Diese Lerneinheit kann nicht mehr geändert werden.', 'LOCKED');
  end if;
  if not exists (select 1 from public.subjects where id = p_subject and family_id = m.family_id) then perform lh_private.fail('Fach nicht gefunden.'); end if;
  if p_exam is not null and not exists (select 1 from public.exams where id = p_exam and child_id = m.user_id) then perform lh_private.fail('Termin nicht gefunden.'); end if;
  if p_task is not null and not exists (select 1 from public.exam_tasks where id = p_task and child_id = m.user_id) then perform lh_private.fail('Lernaufgabe nicht gefunden.'); end if;
  update public.sessions set subject_id = p_subject, goal = trim(p_goal), exam_id = p_exam, task_id = p_task,
    note = nullif(trim(p_note), ''), no_photo = coalesce(p_no_photo, false), no_photo_desc = nullif(trim(p_no_photo_desc), ''),
    updated_at = now()
  where id = p_session;
  return lh_private.session_json(p_session);
end $$;

create or replace function public.session_submit(p_session uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); s public.sessions; v_photos int; v_long int;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.id is null or s.child_id <> m.user_id then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
  if s.status = 'submitted' then return lh_private.session_json(p_session); end if;
  if s.status not in ('draft', 'query') then perform lh_private.fail('Diese Lerneinheit kann nicht eingereicht werden.', 'STATE'); end if;
  select count(*) into v_photos from public.photos where session_id = p_session and deleted_at is null;
  if v_photos = 0 and not (s.no_photo and coalesce(length(trim(s.no_photo_desc)), 0) >= 3) then
    perform lh_private.fail('Bitte ein Foto hinzufügen oder „Ohne Foto – bitte persönlich bestätigen“ wählen und kurz beschreiben, was du gemacht hast.', 'PROOF');
  end if;
  select long_session_seconds into v_long from public.families where id = s.family_id;
  update public.sessions set status = 'submitted', submitted_at = now(), updated_at = now(),
    flags = case when s.measured_seconds > v_long and not ('long' = any(flags)) then flags || 'long'::text else flags end
  where id = p_session;
  perform lh_private.log(s.family_id, s.child_id, 'session', s.id, 'submitted', null);
  return lh_private.session_json(p_session);
end $$;

create or replace function public.session_discard(p_session uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); s public.sessions;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.id is null or s.child_id <> m.user_id then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
  if s.status not in ('running', 'paused', 'draft') or s.submitted_at is not null then
    perform lh_private.fail('Nur nicht eingereichte Entwürfe können verworfen werden.', 'STATE');
  end if;
  update public.sessions set status = 'discarded', updated_at = now(),
    ended_at = coalesce(ended_at, now()), measured_seconds = coalesce(measured_seconds, lh_private.active_seconds(p_session))
  where id = p_session;
  return lh_private.session_json(p_session);
end $$;

-- ---------------------------------------------------------------------------
-- Fotos / Nachweise
-- ---------------------------------------------------------------------------

create or replace function public.register_photo(
  p_id uuid, p_session uuid, p_achievement uuid, p_path text, p_sha256 text, p_mime text, p_size int
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_child uuid; v_family uuid; v_status text; v_count int; v_dup uuid; v_role text := lh_private.my_role(); p public.photos;
begin
  select * into p from public.photos where id = p_id;
  if p.id is not null then
    if p.uploaded_by <> auth.uid() then perform lh_private.fail('Kein Zugriff.', 'FORBIDDEN'); end if;
    return to_jsonb(p);  -- Wiederholung nach Netzwerkfehler
  end if;
  if (p_session is null) = (p_achievement is null) then perform lh_private.fail('Ungültiges Ziel für den Nachweis.'); end if;
  if p_session is not null then
    select child_id, family_id, status into v_child, v_family, v_status from public.sessions where id = p_session for update;
    if v_status is null then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
    if v_role = 'child' and v_status not in ('running', 'paused', 'draft', 'query') then
      perform lh_private.fail('Diese Lerneinheit ist bereits eingereicht oder abgeschlossen.', 'LOCKED');
    end if;
    if p_mime not in ('image/jpeg', 'image/png', 'image/webp') then perform lh_private.fail('Nur Bilder (JPEG, PNG, WebP) erlaubt.'); end if;
  else
    select child_id, family_id, status into v_child, v_family, v_status from public.achievements where id = p_achievement for update;
    if v_status is null then perform lh_private.fail('Leistung nicht gefunden.', 'NOT_FOUND'); end if;
    if v_role = 'child' and v_status not in ('draft', 'query') then
      perform lh_private.fail('Diese Leistung ist bereits eingereicht oder abgeschlossen.', 'LOCKED');
    end if;
    if p_mime not in ('image/jpeg', 'image/png', 'image/webp', 'application/pdf') then perform lh_private.fail('Nur Bilder oder PDF erlaubt.'); end if;
  end if;
  perform lh_private.require_child_or_parent(v_child);
  if p_path is distinct from (v_family::text || '/' || v_child::text || '/' || p_id::text || '.' ||
       case p_mime when 'image/jpeg' then 'jpg' when 'image/png' then 'png' when 'image/webp' then 'webp' else 'pdf' end) then
    perform lh_private.fail('Ungültiger Speicherpfad.');
  end if;
  if p_size <= 0 or p_size > 6291456 then perform lh_private.fail('Datei zu groß (max. 6 MB).'); end if;
  if not exists (select 1 from storage.objects where bucket_id = 'proofs' and name = p_path) then
    perform lh_private.fail('Datei ist noch nicht hochgeladen.', 'UPLOAD_MISSING');
  end if;
  select count(*) into v_count from public.photos
   where deleted_at is null and (session_id = p_session or achievement_id = p_achievement);
  if v_count >= 5 then perform lh_private.fail('Höchstens fünf Fotos pro Eintrag.', 'LIMIT'); end if;
  select id into v_dup from public.photos where family_id = v_family and sha256 = lower(p_sha256) order by created_at limit 1;
  insert into public.photos (id, family_id, child_id, session_id, achievement_id, path, sha256, mime, size_bytes, duplicate_of, uploaded_by)
  values (p_id, v_family, v_child, p_session, p_achievement, p_path, lower(p_sha256), p_mime, p_size, v_dup, auth.uid())
  returning * into p;
  return to_jsonb(p);
end $$;

-- Kind: eigenes Foto vor dem Einreichen entfernen. Eltern: jederzeit (Buchungen bleiben erhalten).
create or replace function public.remove_photo(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare p public.photos; v_status text; v_role text := lh_private.my_role();
begin
  select * into p from public.photos where id = p_id for update;
  if p.id is null then perform lh_private.fail('Foto nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_child_or_parent(p.child_id);
  if v_role = 'child' then
    select status into v_status from public.sessions where id = p.session_id;
    if v_status is null then select status into v_status from public.achievements where id = p.achievement_id; end if;
    if v_status not in ('running', 'paused', 'draft', 'query') then
      perform lh_private.fail('Nach dem Einreichen können nur Eltern Fotos löschen.', 'LOCKED');
    end if;
  end if;
  update public.photos set deleted_at = coalesce(deleted_at, now()), deleted_by = coalesce(deleted_by, auth.uid())
  where id = p_id returning * into p;
  if v_role = 'parent' then
    perform lh_private.log(p.family_id, p.child_id, case when p.session_id is not null then 'session' else 'achievement' end,
                           coalesce(p.session_id, p.achievement_id), 'photo_deleted', null);
  end if;
  return to_jsonb(p);
end $$;

-- ---------------------------------------------------------------------------
-- Prüfung von Lerneinheiten (Eltern)
-- ---------------------------------------------------------------------------

create or replace function public.approve_session(
  p_session uuid, p_confirmed_seconds int, p_correction_reason text, p_ack_flags boolean
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.sessions; v_family uuid; v_pts int; v_rule uuid;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.id is null then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
  v_family := lh_private.require_parent_of(s.child_id);
  if s.status = 'approved' then
    perform lh_private.fail('Diese Lerneinheit wurde bereits freigegeben.', 'ALREADY');
  end if;
  if s.status <> 'submitted' then perform lh_private.fail('Nur eingereichte Lerneinheiten können freigegeben werden.', 'STATE'); end if;
  if p_confirmed_seconds is null or p_confirmed_seconds < 0 or p_confirmed_seconds > 24 * 3600 then
    perform lh_private.fail('Ungültige Lernzeit.');
  end if;
  if s.flags && array['long', 'offline', 'conflict'] and not coalesce(p_ack_flags, false) then
    perform lh_private.fail('Bitte die markierte Dauer bzw. Offline-Zeit ausdrücklich prüfen und bestätigen.', 'ACK_REQUIRED');
  end if;
  if p_confirmed_seconds <> coalesce(s.measured_seconds, 0) then
    if coalesce(length(trim(p_correction_reason)), 0) < 3 then
      perform lh_private.fail('Bitte einen Grund für die Zeitkorrektur angeben.', 'REASON_REQUIRED');
    end if;
    insert into public.session_corrections (session_id, family_id, child_id, old_seconds, new_seconds, reason, created_by)
    values (s.id, s.family_id, s.child_id, s.measured_seconds, p_confirmed_seconds, trim(p_correction_reason), auth.uid());
  end if;
  v_pts := lh_private.credit_time(s.child_id, p_confirmed_seconds, s.id, 'Lernzeit: ' || s.goal);
  select rule_id into v_rule from public.time_credits where session_id = s.id;
  update public.sessions set status = 'approved', confirmed_seconds = p_confirmed_seconds, points_awarded = v_pts,
    rule_id = v_rule, reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now(),
    flags = case when p_confirmed_seconds <> coalesce(s.measured_seconds, 0) and not ('corrected' = any(flags)) then flags || 'corrected'::text else flags end
  where id = s.id;
  if s.task_id is not null then
    update public.exam_tasks set done_at = coalesce(done_at, now()), done_session_id = coalesce(done_session_id, s.id) where id = s.task_id;
  end if;
  perform lh_private.log(s.family_id, s.child_id, 'session', s.id, 'approved', nullif(trim(p_correction_reason), ''));
  return lh_private.session_json(s.id);
end $$;

create or replace function public.review_session(p_session uuid, p_action text, p_message text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s public.sessions;
begin
  select * into s from public.sessions where id = p_session for update;
  if s.id is null then perform lh_private.fail('Lerneinheit nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_parent_of(s.child_id);
  if p_action not in ('query', 'rejected') then perform lh_private.fail('Unbekannte Aktion.'); end if;
  if s.status <> 'submitted' then perform lh_private.fail('Nur eingereichte Lerneinheiten können so bearbeitet werden.', 'STATE'); end if;
  if coalesce(length(trim(p_message)), 0) < 3 then perform lh_private.fail('Bitte kurz erklären.', 'REASON_REQUIRED'); end if;
  update public.sessions set status = p_action, review_note = trim(p_message), reviewed_at = now(), reviewed_by = auth.uid(), updated_at = now()
  where id = s.id;
  perform lh_private.log(s.family_id, s.child_id, 'session', s.id, p_action, trim(p_message));
  return lh_private.session_json(s.id);
end $$;

-- Manuell nachgetragene Einheit (z. B. vergessen zu starten). Wird als „manuell“ gekennzeichnet.
create or replace function public.parent_add_session(
  p_id uuid, p_child uuid, p_subject uuid, p_goal text, p_learn_date date, p_seconds int, p_reason text, p_exam uuid
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid := lh_private.require_parent_of(p_child); v_pts int; v_rule uuid;
begin
  if exists (select 1 from public.sessions where id = p_id) then return lh_private.session_json(p_id); end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then perform lh_private.fail('Bitte einen Grund angeben.', 'REASON_REQUIRED'); end if;
  if p_seconds <= 0 or p_seconds > 24 * 3600 then perform lh_private.fail('Ungültige Lernzeit.'); end if;
  if p_learn_date > lh_private.today() then perform lh_private.fail('Lerntag liegt in der Zukunft.'); end if;
  if not exists (select 1 from public.subjects where id = p_subject and family_id = v_family) then perform lh_private.fail('Fach nicht gefunden.'); end if;
  if p_exam is not null and not exists (select 1 from public.exams where id = p_exam and child_id = p_child) then perform lh_private.fail('Termin nicht gefunden.'); end if;
  insert into public.sessions (id, family_id, child_id, subject_id, goal, exam_id, status, learn_date, measured_seconds,
                               confirmed_seconds, manual, flags, no_photo, no_photo_desc, submitted_at, reviewed_at, reviewed_by)
  values (p_id, v_family, p_child, p_subject, trim(p_goal), p_exam, 'approved', p_learn_date, null, p_seconds, true,
          array['manual'], true, trim(p_reason), now(), now(), auth.uid());
  insert into public.session_corrections (session_id, family_id, child_id, old_seconds, new_seconds, reason, created_by)
  values (p_id, v_family, p_child, null, p_seconds, 'Manuell nachgetragen: ' || trim(p_reason), auth.uid());
  v_pts := lh_private.credit_time(p_child, p_seconds, p_id, 'Nachgetragene Lernzeit: ' || trim(p_goal));
  select rule_id into v_rule from public.time_credits where session_id = p_id;
  update public.sessions set points_awarded = v_pts, rule_id = v_rule where id = p_id;
  perform lh_private.log(v_family, p_child, 'session', p_id, 'manual_added', trim(p_reason));
  return lh_private.session_json(p_id);
end $$;

-- ---------------------------------------------------------------------------
-- Schulische Leistungen
-- ---------------------------------------------------------------------------

create or replace function public.achievement_save(
  p_id uuid, p_kind text, p_subject uuid, p_title text, p_date date, p_grade int, p_ungraded boolean,
  p_exam uuid, p_proof_in_person boolean
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); a public.achievements; r public.reward_rules;
begin
  if p_exam is not null and not exists (select 1 from public.exams where id = p_exam and child_id = m.user_id) then
    perform lh_private.fail('Termin nicht gefunden.');
  end if;
  if not exists (select 1 from public.subjects where id = p_subject and family_id = m.family_id) then perform lh_private.fail('Fach nicht gefunden.'); end if;
  if coalesce(p_ungraded, false) and p_kind not in ('portfolio', 'referat') then
    perform lh_private.fail('„Unbenotet“ gibt es nur für Portfolio und Referat.');
  end if;
  if not coalesce(p_ungraded, false) and (p_grade is null or p_grade not between 1 and 5) then
    perform lh_private.fail('Bitte eine Note von 1 bis 5 wählen.');
  end if;
  if p_date > lh_private.today() then perform lh_private.fail('Das Datum liegt in der Zukunft.'); end if;
  r := lh_private.current_rule(m.family_id);
  select * into a from public.achievements where id = p_id for update;
  begin
    if a.id is null then
      insert into public.achievements (id, family_id, child_id, kind, subject_id, title, achieved_on, grade, ungraded, exam_id,
                                       proof_in_person, status, rule_id, proposed_points)
      values (p_id, m.family_id, m.user_id, p_kind, p_subject, trim(p_title), p_date,
              case when coalesce(p_ungraded, false) then null else p_grade end, coalesce(p_ungraded, false), p_exam,
              coalesce(p_proof_in_person, false), 'draft', r.id,
              lh_private.grade_points(r, p_kind, case when coalesce(p_ungraded, false) then null else p_grade end))
      returning * into a;
    else
      if a.child_id <> m.user_id then perform lh_private.fail('Kein Zugriff.', 'FORBIDDEN'); end if;
      if a.status not in ('draft', 'query') then perform lh_private.fail('Diese Leistung kann nicht mehr geändert werden.', 'LOCKED'); end if;
      update public.achievements set kind = p_kind, subject_id = p_subject, title = trim(p_title), achieved_on = p_date,
        grade = case when coalesce(p_ungraded, false) then null else p_grade end, ungraded = coalesce(p_ungraded, false),
        exam_id = p_exam, proof_in_person = coalesce(p_proof_in_person, false), rule_id = r.id,
        proposed_points = lh_private.grade_points(r, p_kind, case when coalesce(p_ungraded, false) then null else p_grade end)
      where id = p_id returning * into a;
    end if;
  exception when unique_violation then
    perform lh_private.fail('Für diesen Prüfungstermin wurde bereits ein Ergebnis eingereicht.', 'DUPLICATE');
  end;
  return to_jsonb(a);
end $$;

create or replace function public.achievement_submit(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); a public.achievements; r public.reward_rules;
begin
  select * into a from public.achievements where id = p_id for update;
  if a.id is null or a.child_id <> m.user_id then perform lh_private.fail('Leistung nicht gefunden.', 'NOT_FOUND'); end if;
  if a.status = 'submitted' then return to_jsonb(a); end if;
  if a.status not in ('draft', 'query') then perform lh_private.fail('Diese Leistung kann nicht eingereicht werden.', 'STATE'); end if;
  if not a.proof_in_person and not exists (select 1 from public.photos where achievement_id = p_id and deleted_at is null) then
    perform lh_private.fail('Bitte ein Foto/eine Datei hinzufügen oder „Zeige ich persönlich“ wählen.', 'PROOF');
  end if;
  -- Zusage zum Zeitpunkt der Einreichung festhalten
  r := lh_private.current_rule(a.family_id);
  update public.achievements set status = 'submitted', submitted_at = now(), rule_id = r.id,
    proposed_points = lh_private.grade_points(r, a.kind, a.grade)
  where id = p_id returning * into a;
  perform lh_private.log(a.family_id, a.child_id, 'achievement', a.id, 'submitted', null);
  return to_jsonb(a);
end $$;

-- Mögliche Doppeleinreichungen (gleiches Fach, Typ, Titel, Datum)
create or replace function public.achievement_duplicates(p_id uuid) returns setof public.achievements
language sql stable security definer set search_path = public, pg_temp as $$
  select b.* from public.achievements a join public.achievements b
    on b.child_id = a.child_id and b.id <> a.id and b.subject_id = a.subject_id and b.kind = a.kind
   and lower(trim(b.title)) = lower(trim(a.title)) and b.achieved_on = a.achieved_on and b.status <> 'rejected'
  where a.id = p_id and lh_private.can_see_child(a.family_id, a.child_id)
$$;

create or replace function public.approve_achievement(
  p_id uuid, p_points int, p_reason text, p_ack_duplicate boolean
) returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.achievements; r_now public.reward_rules; r_then public.reward_rules; v_pts int; v_reason text;
begin
  select * into a from public.achievements where id = p_id for update;
  if a.id is null then perform lh_private.fail('Leistung nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_parent_of(a.child_id);
  if a.status = 'approved' then perform lh_private.fail('Diese Leistung wurde bereits freigegeben.', 'ALREADY'); end if;
  if a.status <> 'submitted' then perform lh_private.fail('Nur eingereichte Leistungen können freigegeben werden.', 'STATE'); end if;
  if exists (select 1 from public.achievement_duplicates(p_id) d where d.status = 'approved') and not coalesce(p_ack_duplicate, false) then
    perform lh_private.fail('Eine gleiche Leistung wurde bereits freigegeben. Bitte prüfen und ausdrücklich bestätigen.', 'DUPLICATE');
  end if;
  if a.ungraded then
    if p_points is null or p_points < 0 then perform lh_private.fail('Bitte eine individuelle Belohnung festlegen (0 ist möglich).', 'POINTS_REQUIRED'); end if;
    if coalesce(length(trim(p_reason)), 0) < 3 then perform lh_private.fail('Bitte die Belohnung begründen.', 'REASON_REQUIRED'); end if;
    v_pts := p_points; v_reason := trim(p_reason);
  else
    -- zugesagte Punkte nie verringern: Maximum aus Regel bei Einreichung und aktueller Regel
    select * into r_then from public.reward_rules where id = a.rule_id;
    r_now := lh_private.current_rule(a.family_id);
    v_pts := greatest(lh_private.grade_points(r_then, a.kind, a.grade), lh_private.grade_points(r_now, a.kind, a.grade));
    v_reason := initcap(a.kind) || ' ' || a.title || ': Note ' || a.grade;
  end if;
  if v_pts > 0 then
    perform lh_private.book(a.child_id, 'grade', v_pts, true, 'achievement', a.id, v_reason, a.rule_id, null);
  end if;
  update public.achievements set status = 'approved', points_awarded = v_pts, award_reason = v_reason,
    reviewed_at = now(), reviewed_by = auth.uid()
  where id = p_id returning * into a;
  perform lh_private.log(a.family_id, a.child_id, 'achievement', a.id, 'approved', v_reason);
  return to_jsonb(a);
end $$;

create or replace function public.review_achievement(p_id uuid, p_action text, p_message text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.achievements;
begin
  select * into a from public.achievements where id = p_id for update;
  if a.id is null then perform lh_private.fail('Leistung nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_parent_of(a.child_id);
  if p_action not in ('query', 'rejected') then perform lh_private.fail('Unbekannte Aktion.'); end if;
  if a.status <> 'submitted' then perform lh_private.fail('Nur eingereichte Leistungen können so bearbeitet werden.', 'STATE'); end if;
  if coalesce(length(trim(p_message)), 0) < 3 then perform lh_private.fail('Bitte kurz erklären.', 'REASON_REQUIRED'); end if;
  update public.achievements set status = p_action, review_note = trim(p_message), reviewed_at = now(), reviewed_by = auth.uid()
  where id = p_id returning * into a;
  perform lh_private.log(a.family_id, a.child_id, 'achievement', a.id, p_action, trim(p_message));
  return to_jsonb(a);
end $$;

-- Elternteil hat den Nachweis persönlich eingesehen (ersetzt Foto).
create or replace function public.achievement_proof_seen(p_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a public.achievements;
begin
  select * into a from public.achievements where id = p_id for update;
  if a.id is null then perform lh_private.fail('Leistung nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_parent_of(a.child_id);
  update public.achievements set proof_seen_note = coalesce(nullif(trim(p_note), ''), 'Persönlich eingesehen') || ' (' ||
    to_char(now() at time zone 'Europe/Vienna', 'DD.MM.YYYY') || ')'
  where id = p_id returning * into a;
  perform lh_private.log(a.family_id, a.child_id, 'achievement', a.id, 'proof_seen', p_note);
  return to_jsonb(a);
end $$;

-- ---------------------------------------------------------------------------
-- Bonus, Gegenbuchung, Auszahlung, Sparziel
-- ---------------------------------------------------------------------------

create or replace function public.grant_bonus(p_id uuid, p_child uuid, p_points int, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_family uuid := lh_private.require_parent_of(p_child); v_entry bigint;
begin
  if p_points <= 0 or p_points > 100000 then perform lh_private.fail('Ungültige Punktzahl.'); end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then perform lh_private.fail('Bitte den Bonus begründen.', 'REASON_REQUIRED'); end if;
  select id into v_entry from public.ledger where kind = 'bonus' and source_type = 'bonus' and source_id = p_id;
  if v_entry is null then
    begin
      v_entry := lh_private.book(p_child, 'bonus', p_points, true, 'bonus', p_id, trim(p_reason), null, null);
    exception when unique_violation then
      select id into v_entry from public.ledger where kind = 'bonus' and source_type = 'bonus' and source_id = p_id;
    end;
  end if;
  return (select to_jsonb(l) from public.ledger l where id = v_entry);
end $$;

-- Gegenbuchung: berichtigt eine versehentliche Buchung nachvollziehbar (keine Strafen, kein Überschreiben).
create or replace function public.reverse_ledger(p_id uuid, p_entry bigint, p_points int, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare l public.ledger; v_done int; v_amount int; v_entry bigint;
begin
  select * into l from public.ledger where id = p_entry for update;
  if l.id is null then perform lh_private.fail('Buchung nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_parent_of(l.child_id);
  if exists (select 1 from public.ledger where kind = 'correction' and source_type = 'correction' and source_id = p_id) then
    return (select to_jsonb(x) from public.ledger x where source_id = p_id and kind = 'correction');
  end if;
  if l.kind = 'correction' then perform lh_private.fail('Gegenbuchungen können nicht erneut berichtigt werden.'); end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then perform lh_private.fail('Bitte die Berichtigung begründen.', 'REASON_REQUIRED'); end if;
  select coalesce(sum(points), 0) into v_done from public.ledger where reverses = p_entry;
  if l.kind = 'payout' then
    v_amount := -l.points - v_done;  -- Auszahlung irrtümlich gebucht: vollständig zurückgeben
    if v_amount <= 0 then perform lh_private.fail('Diese Buchung wurde bereits berichtigt.'); end if;
  else
    v_amount := -coalesce(p_points, l.points);
    if p_points is null or p_points <= 0 or p_points > l.points + v_done then
      perform lh_private.fail('Die Berichtigung darf die ursprüngliche Buchung nicht übersteigen.');
    end if;
  end if;
  v_entry := lh_private.book(l.child_id, 'correction', v_amount, l.affects_level, 'correction', p_id,
                             trim(p_reason), l.rule_id, null, p_entry);
  return (select to_jsonb(x) from public.ledger x where id = v_entry);
end $$;

create or replace function public.payout_request(p_id uuid, p_points int) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); w public.child_wallets; f public.families; r public.payout_requests;
begin
  select * into r from public.payout_requests where id = p_id;
  if r.id is not null then
    if r.child_id <> m.user_id then perform lh_private.fail('Kein Zugriff.', 'FORBIDDEN'); end if;
    return to_jsonb(r);
  end if;
  select * into f from public.families where id = m.family_id;
  select * into w from public.child_wallets where child_id = m.user_id for update;
  if p_points < f.payout_min or p_points % f.payout_step <> 0 then
    perform lh_private.fail(format('Auszahlungen sind ab %s Punkten in %s-er-Schritten möglich.', f.payout_min, f.payout_step), 'STEP');
  end if;
  if p_points > w.balance - w.reserved then
    perform lh_private.fail('Nicht genug verfügbares Guthaben.', 'INSUFFICIENT');
  end if;
  update public.child_wallets set reserved = reserved + p_points where child_id = m.user_id;
  insert into public.payout_requests (id, family_id, child_id, points, status) values (p_id, m.family_id, m.user_id, p_points, 'requested')
  returning * into r;
  perform lh_private.log(m.family_id, m.user_id, 'payout', p_id, 'requested', null);
  return to_jsonb(r);
end $$;

create or replace function public.payout_withdraw(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); r public.payout_requests;
begin
  select * into r from public.payout_requests where id = p_id for update;
  if r.id is null or r.child_id <> m.user_id then perform lh_private.fail('Anfrage nicht gefunden.', 'NOT_FOUND'); end if;
  if r.status = 'withdrawn' then return to_jsonb(r); end if;
  if r.status <> 'requested' then perform lh_private.fail('Diese Anfrage ist bereits erledigt.', 'STATE'); end if;
  perform 1 from public.child_wallets where child_id = r.child_id for update;
  update public.child_wallets set reserved = reserved - r.points where child_id = r.child_id;
  update public.payout_requests set status = 'withdrawn', decided_at = now(), decided_by = auth.uid() where id = p_id returning * into r;
  perform lh_private.log(r.family_id, r.child_id, 'payout', p_id, 'withdrawn', null);
  return to_jsonb(r);
end $$;

create or replace function public.payout_decide(p_id uuid, p_action text, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.payout_requests;
begin
  select * into r from public.payout_requests where id = p_id for update;
  if r.id is null then perform lh_private.fail('Anfrage nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_parent_of(r.child_id);
  if p_action not in ('paid', 'rejected') then perform lh_private.fail('Unbekannte Aktion.'); end if;
  if r.status = p_action then return to_jsonb(r); end if;  -- Doppelklick: nichts erneut buchen
  if r.status <> 'requested' then perform lh_private.fail('Diese Anfrage ist bereits erledigt.', 'STATE'); end if;
  perform 1 from public.child_wallets where child_id = r.child_id for update;
  update public.child_wallets set reserved = reserved - r.points where child_id = r.child_id;
  if p_action = 'paid' then
    perform lh_private.book(r.child_id, 'payout', -r.points, false, 'payout', r.id,
                            coalesce(nullif(trim(p_note), ''), 'Auszahlung ' || to_char(r.points / 100.0, 'FM999990.00') || ' €'), null, null);
  end if;
  update public.payout_requests set status = p_action, note = nullif(trim(p_note), ''), decided_at = now(), decided_by = auth.uid()
  where id = p_id returning * into r;
  perform lh_private.log(r.family_id, r.child_id, 'payout', p_id, p_action, p_note);
  return to_jsonb(r);
end $$;

create or replace function public.set_savings_goal(p_name text, p_target_cents int) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare m public.members := lh_private.require_child(); g public.savings_goals;
begin
  if p_name is null then
    delete from public.savings_goals where child_id = m.user_id;
    return null;
  end if;
  insert into public.savings_goals (child_id, family_id, name, target_cents) values (m.user_id, m.family_id, trim(p_name), p_target_cents)
  on conflict (child_id) do update set name = excluded.name, target_cents = excluded.target_cents, created_at = now()
  returning * into g;
  return to_jsonb(g);
end $$;

-- ---------------------------------------------------------------------------
-- Übersichten
-- ---------------------------------------------------------------------------

create or replace function public.child_overview(p_child uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_family uuid := lh_private.require_child_or_parent(p_child);
  w public.child_wallets; f public.families; r public.reward_rules;
  v_pending_sec int; v_pending_grade int; v_approved int; v_subjects int; v_level int; v_pending_time_pts int;
begin
  select * into w from public.child_wallets where child_id = p_child;
  select * into f from public.families where id = v_family;
  select * into r from public.reward_rules where id = w.bank_rule_id;
  select coalesce(sum(measured_seconds), 0) into v_pending_sec from public.sessions where child_id = p_child and status = 'submitted';
  select coalesce(sum(proposed_points), 0) into v_pending_grade from public.achievements where child_id = p_child and status = 'submitted';
  select count(*), count(distinct subject_id) into v_approved, v_subjects from public.sessions where child_id = p_child and status = 'approved';
  v_pending_time_pts := ((w.bank_seconds + v_pending_sec) / r.time_block_seconds) * r.time_points_per_block;
  v_level := 1 + greatest(w.lifetime_points, 0) / f.level_points;
  return jsonb_build_object(
    'balance', w.balance, 'reserved', w.reserved, 'available', w.balance - w.reserved,
    'lifetime_points', w.lifetime_points, 'level', v_level,
    'level_progress', greatest(w.lifetime_points, 0) % f.level_points, 'level_points', f.level_points,
    'bank_seconds', w.bank_seconds, 'block_seconds', r.time_block_seconds, 'points_per_block', r.time_points_per_block,
    'seconds_to_next_block', r.time_block_seconds - w.bank_seconds,
    'legacy_bank', coalesce((select jsonb_agg(jsonb_build_object('seconds', l.seconds, 'block_seconds', rr.time_block_seconds, 'points', rr.time_points_per_block))
                             from public.time_bank_legacy l join public.reward_rules rr on rr.id = l.rule_id where l.child_id = p_child), '[]'::jsonb),
    'pending_seconds', v_pending_sec, 'pending_time_points_estimate', v_pending_time_pts, 'pending_grade_points', v_pending_grade,
    'open_queries', (select count(*) from public.sessions where child_id = p_child and status = 'query')
                  + (select count(*) from public.achievements where child_id = p_child and status = 'query'),
    'payout_min', f.payout_min, 'payout_step', f.payout_step,
    'goal', (select to_jsonb(g) from public.savings_goals g where g.child_id = p_child),
    'badges', jsonb_build_array(
      jsonb_build_object('key', 'first', 'title', 'Erste Lerneinheit', 'done', v_approved >= 1, 'progress', least(v_approved, 1), 'target', 1),
      jsonb_build_object('key', 'five', 'title', 'Fünf bestätigte Lerneinheiten', 'done', v_approved >= 5, 'progress', least(v_approved, 5), 'target', 5),
      jsonb_build_object('key', 'three_subjects', 'title', 'In drei verschiedenen Fächern gelernt', 'done', v_subjects >= 3, 'progress', least(v_subjects, 3), 'target', 3)),
    'rule', to_jsonb(lh_private.current_rule(v_family)),
    'server_now', now()
  );
end $$;

-- Lernzeit je Kalendertag (Europe/Vienna), bestätigt bzw. noch ungeprüft.
create or replace function public.learning_by_day(p_child uuid, p_from date, p_to date)
returns table (day date, confirmed_seconds int, pending_seconds int)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform lh_private.require_child_or_parent(p_child);
  return query
  select d.day,
         coalesce(sum(d.seconds) filter (where s.status = 'approved'), 0)::int,
         coalesce(sum(d.seconds) filter (where s.status in ('submitted', 'draft', 'query', 'running', 'paused')), 0)::int
  from public.sessions s, lateral lh_private.session_days(s.id) d
  where s.child_id = p_child and s.status not in ('discarded', 'rejected')
    and s.learn_date between p_from - 1 and p_to
    and d.day between p_from and p_to
  group by d.day order by d.day;
end $$;

create or replace function public.exam_overview(p_exam uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare e public.exams;
begin
  select * into e from public.exams where id = p_exam;
  if e.id is null then perform lh_private.fail('Termin nicht gefunden.', 'NOT_FOUND'); end if;
  perform lh_private.require_child_or_parent(e.child_id);
  return jsonb_build_object(
    'exam', to_jsonb(e),
    'confirmed_seconds', (select coalesce(sum(confirmed_seconds), 0) from public.sessions where exam_id = p_exam and status = 'approved'),
    'pending_seconds', (select coalesce(sum(coalesce(measured_seconds, 0)), 0) from public.sessions where exam_id = p_exam and status in ('submitted', 'draft', 'query')),
    'sessions', coalesce((select jsonb_agg(to_jsonb(s) order by s.learn_date, s.created_at) from public.sessions s where s.exam_id = p_exam and s.status <> 'discarded'), '[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(to_jsonb(t) order by t.due_date) from public.exam_tasks t where t.exam_id = p_exam), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(to_jsonb(p) order by p.created_at) from public.photos p join public.sessions s on s.id = p.session_id
                        where s.exam_id = p_exam and p.deleted_at is null and s.status <> 'discarded'), '[]'::jsonb),
    'achievement', (select to_jsonb(a) from public.achievements a where a.exam_id = p_exam and a.status <> 'rejected' limit 1)
  );
end $$;

-- Monatsübersicht für Eltern. Zeitraum = Kalendermonat in Europe/Vienna; Stichtagswerte = jetzt.
create or replace function public.monthly_overview(p_year int, p_month int) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  v_family uuid := lh_private.require_parent();
  v_from timestamptz := make_timestamptz(p_year, p_month, 1, 0, 0, 0, 'Europe/Vienna');
  -- Monatsende kalendarisch bestimmen (nicht per UTC-Intervall, sonst verschiebt sich die Grenze)
  v_next date := (make_date(p_year, p_month, 1) + interval '1 month')::date;
  v_to timestamptz := make_timestamptz(extract(year from v_next)::int, extract(month from v_next)::int, 1, 0, 0, 0, 'Europe/Vienna');
begin
  return jsonb_build_object(
    'period_from', (v_from at time zone 'Europe/Vienna')::date,
    'period_to', ((v_to at time zone 'Europe/Vienna')::date - 1),
    'as_of', now(),
    'children', coalesce((
      select jsonb_agg(jsonb_build_object(
        'child_id', m.user_id, 'name', m.display_name,
        'earned_points', (select coalesce(sum(points), 0) from public.ledger l where l.child_id = m.user_id and l.affects_level and l.created_at >= v_from and l.created_at < v_to),
        'paid_cents', (select coalesce(-sum(points), 0) from public.ledger l where l.child_id = m.user_id and l.kind = 'payout' and l.created_at >= v_from and l.created_at < v_to)
                    - (select coalesce(sum(points), 0) from public.ledger l where l.child_id = m.user_id and l.kind = 'correction' and not l.affects_level and l.created_at >= v_from and l.created_at < v_to),
        'confirmed_seconds', (select coalesce(sum(d.seconds), 0) from public.sessions s, lateral lh_private.session_days(s.id) d
                              where s.child_id = m.user_id and s.status = 'approved'
                                and d.day >= (v_from at time zone 'Europe/Vienna')::date and d.day < (v_to at time zone 'Europe/Vienna')::date),
        'reserved_now', w.reserved,
        'open_obligation_now', w.balance
      ) order by m.display_name)
      from public.members m join public.child_wallets w on w.child_id = m.user_id
      where m.family_id = v_family and m.role = 'child'), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------------
-- Ausführungsrechte
-- ---------------------------------------------------------------------------

revoke execute on all functions in schema public from public, anon;
grant execute on all functions in schema public to authenticated;
revoke execute on function public.admin_register_member(uuid, uuid, text, text, text) from authenticated;
revoke execute on function public.admin_assert_parent(uuid, uuid) from authenticated;
grant execute on function public.admin_register_member(uuid, uuid, text, text, text) to service_role;
grant execute on function public.admin_assert_parent(uuid, uuid) to service_role;

revoke execute on all functions in schema lh_private from public, anon, authenticated;
grant execute on function lh_private.my_family(), lh_private.my_role(), lh_private.can_see_child(uuid, uuid), lh_private.today() to authenticated;

alter default privileges in schema public revoke execute on functions from public, anon;
