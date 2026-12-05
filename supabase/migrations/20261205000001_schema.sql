-- Lernheld – Datenmodell, Zugriffsregeln (RLS) und Speicherregeln
-- Grundsatz: Clients dürfen Tabellen nur LESEN (RLS). Jede Änderung läuft über
-- SECURITY-DEFINER-Funktionen in public (RPC), die Rolle, Familie und Status prüfen.
-- Interne Hilfsfunktionen liegen im nicht per API erreichbaren Schema lh_private.

create schema if not exists lh_private;
revoke all on schema lh_private from public;
grant usage on schema lh_private to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Tabellen
-- ---------------------------------------------------------------------------

create table public.families (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 80),
  default_lead_days int not null default 7 check (default_lead_days between 1 and 60),
  long_session_seconds int not null default 7200 check (long_session_seconds >= 1800),
  pause_hint_minutes int not null default 20 check (pause_hint_minutes between 5 and 120),
  level_points int not null default 1000 check (level_points > 0),
  payout_step int not null default 1000 check (payout_step > 0),
  payout_min int not null default 1000 check (payout_min > 0),
  exams_seeded_at timestamptz,
  exams_updated_at timestamptz,
  exams_update_source text,
  created_at timestamptz not null default now()
);

create table public.members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  role text not null check (role in ('parent', 'child')),
  display_name text not null check (length(display_name) between 1 and 40),
  username text unique check (username ~ '^[a-z0-9._-]{3,24}$'),
  created_at timestamptz not null default now(),
  check ((role = 'child') = (username is not null))
);
create index on public.members (family_id);

-- Belohnungsregeln sind versioniert: jede Änderung erzeugt eine neue Version,
-- alte Versionen bleiben für nachvollziehbare Buchungen erhalten.
create table public.reward_rules (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  version int not null,
  time_points_per_block int not null check (time_points_per_block > 0),
  time_block_seconds int not null check (time_block_seconds >= 60),
  grade_points jsonb not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id),
  unique (family_id, version)
);

create table public.subjects (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  code text not null check (length(code) between 1 and 12),
  name text not null check (length(name) between 1 and 60),
  color text not null default '#5b6cff' check (color ~ '^#[0-9a-fA-F]{6}$'),
  archived boolean not null default false,
  sort int not null default 100,
  unique (family_id, code)
);

create table public.child_wallets (
  child_id uuid primary key references public.members(user_id) on delete cascade,
  family_id uuid not null references public.families(id) on delete cascade,
  balance int not null default 0,          -- bestätigt, noch nicht ausgezahlt (inkl. reserviert)
  reserved int not null default 0,         -- für offene Auszahlungsanfragen reserviert
  lifetime_points int not null default 0,  -- Grundlage für Level (sinkt nicht durch Auszahlungen)
  bank_seconds int not null default 0,     -- bestätigte Restzeit bis zum nächsten Punkteblock
  bank_rule_id uuid not null references public.reward_rules(id),
  check (balance >= 0), check (reserved >= 0), check (reserved <= balance), check (bank_seconds >= 0)
);

-- Restzeit unter einer besseren, älteren Regel (entsteht nur, wenn der Satz gesenkt wird).
create table public.time_bank_legacy (
  id bigserial primary key,
  child_id uuid not null references public.child_wallets(child_id) on delete cascade,
  family_id uuid not null,
  rule_id uuid not null references public.reward_rules(id),
  seconds int not null check (seconds > 0),
  created_at timestamptz not null default now()
);

create table public.savings_goals (
  child_id uuid primary key references public.members(user_id) on delete cascade,
  family_id uuid not null,
  name text not null check (length(name) between 1 and 60),
  target_cents int not null check (target_cents between 100 and 10000000),
  created_at timestamptz not null default now()
);

create table public.exams (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.families(id) on delete cascade,
  child_id uuid not null references public.members(user_id) on delete cascade,
  subject_id uuid not null references public.subjects(id),
  kind text not null check (kind in ('schularbeit', 'test', 'portfolio', 'referat')),
  title text not null check (length(title) between 1 and 80),
  exam_date date not null,
  exam_time time,
  topics text check (length(topics) <= 2000),
  lead_days int check (lead_days between 1 and 60),       -- null = Familienstandard
  status text not null default 'planned' check (status in ('planned', 'cancelled')),
  created_on date not null,
  seed_key text,
  source text,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id),
  unique (child_id, seed_key)
);
create index on public.exams (child_id, exam_date);

create table public.exam_tasks (
  id uuid primary key default gen_random_uuid(),
  exam_id uuid not null references public.exams(id) on delete cascade,
  family_id uuid not null,
  child_id uuid not null,
  due_date date not null,
  title text not null check (length(title) between 1 and 80),
  minutes int not null check (minutes between 5 and 240),
  step int,                       -- Plan-Schritt (Tage vor Termin); null bei eigenen Aufgaben
  custom boolean not null default false,
  hidden boolean not null default false,   -- entfernter Vorschlag (wird nicht neu erzeugt)
  done_at timestamptz,
  done_session_id uuid,
  created_at timestamptz not null default now()
);
create index on public.exam_tasks (child_id, due_date);

create table public.sessions (
  id uuid primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  child_id uuid not null references public.members(user_id) on delete cascade,
  subject_id uuid not null references public.subjects(id),
  goal text not null check (length(goal) between 1 and 120),
  exam_id uuid references public.exams(id) on delete set null,
  task_id uuid references public.exam_tasks(id) on delete set null,
  status text not null check (status in ('running', 'paused', 'draft', 'submitted', 'approved', 'query', 'rejected', 'discarded')),
  started_at timestamptz,
  ended_at timestamptz,
  learn_date date not null,
  measured_seconds int,
  confirmed_seconds int,
  note text check (length(note) <= 500),
  no_photo boolean not null default false,
  no_photo_desc text check (length(no_photo_desc) <= 300),
  manual boolean not null default false,
  flags text[] not null default '{}',
  review_note text,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  points_awarded int,
  rule_id uuid references public.reward_rules(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Pro Kind höchstens eine aktive Einheit – unabhängig von Tabs und Geräten.
create unique index sessions_one_active on public.sessions (child_id) where status in ('running', 'paused');
create index on public.sessions (child_id, status);
create index on public.sessions (exam_id);

create table public.session_events (
  id uuid primary key,             -- vom Client vergeben -> Wiederholungen sind idempotent
  session_id uuid not null references public.sessions(id) on delete cascade,
  kind text not null check (kind in ('start', 'pause', 'resume', 'stop')),
  at timestamptz not null,          -- maßgeblicher Zeitpunkt (Server oder geprüfte Offline-Zeit)
  client_at timestamptz,
  offline boolean not null default false,
  created_at timestamptz not null default now(),
  seq bigserial
);
create index on public.session_events (session_id, at, seq);

create table public.session_corrections (
  id bigserial primary key,
  session_id uuid not null references public.sessions(id) on delete cascade,
  family_id uuid not null,
  child_id uuid not null,
  old_seconds int,
  new_seconds int not null,
  reason text not null,
  created_by uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

create table public.achievements (
  id uuid primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  child_id uuid not null references public.members(user_id) on delete cascade,
  kind text not null check (kind in ('schularbeit', 'test', 'portfolio', 'referat')),
  subject_id uuid not null references public.subjects(id),
  title text not null check (length(title) between 1 and 80),
  achieved_on date not null,
  grade int check (grade between 1 and 5),
  ungraded boolean not null default false,
  exam_id uuid references public.exams(id) on delete set null,
  proof_in_person boolean not null default false,
  proof_seen_note text,
  status text not null check (status in ('draft', 'submitted', 'approved', 'query', 'rejected')),
  rule_id uuid not null references public.reward_rules(id),
  proposed_points int,
  points_awarded int,
  award_reason text,
  review_note text,
  submitted_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  check (ungraded = (grade is null)),
  check (not ungraded or kind in ('portfolio', 'referat'))
);
-- Ein Prüfungstermin kann höchstens ein (nicht abgelehntes) Ergebnis haben.
create unique index achievements_one_per_exam on public.achievements (exam_id) where exam_id is not null and status <> 'rejected';
create index on public.achievements (child_id, status);

create table public.photos (
  id uuid primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  child_id uuid not null,
  session_id uuid references public.sessions(id) on delete cascade,
  achievement_id uuid references public.achievements(id) on delete cascade,
  path text not null unique,
  sha256 text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  mime text not null,
  size_bytes int not null,
  duplicate_of uuid references public.photos(id) on delete set null,
  uploaded_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  deleted_at timestamptz,
  deleted_by uuid references auth.users(id),
  check ((session_id is null) <> (achievement_id is null))
);
create index on public.photos (session_id);
create index on public.photos (achievement_id);
create index on public.photos (family_id, sha256);

create table public.ledger (
  id bigserial primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  child_id uuid not null references public.child_wallets(child_id) on delete cascade,
  kind text not null check (kind in ('time', 'grade', 'bonus', 'correction', 'payout')),
  points int not null check (points <> 0),
  affects_level boolean not null,
  source_type text not null,
  source_id uuid,
  reverses bigint references public.ledger(id),
  reason text,
  rule_id uuid references public.reward_rules(id),
  seconds int,
  balance_after int not null,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index on public.ledger (child_id, created_at);
-- Schutz gegen doppelte Ausführung: je Quelle nur eine Buchung dieser Art.
create unique index ledger_once_per_source on public.ledger (kind, source_type, source_id) where source_id is not null;

create table public.time_credits (
  session_id uuid primary key references public.sessions(id) on delete cascade,
  family_id uuid not null,
  child_id uuid not null,
  seconds int not null,
  points int not null,
  bank_after int not null,
  rule_id uuid not null references public.reward_rules(id),
  created_at timestamptz not null default now()
);

create table public.payout_requests (
  id uuid primary key,
  family_id uuid not null references public.families(id) on delete cascade,
  child_id uuid not null references public.child_wallets(child_id) on delete cascade,
  points int not null check (points > 0),
  status text not null check (status in ('requested', 'paid', 'rejected', 'withdrawn')),
  note text,
  requested_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by uuid references auth.users(id)
);
create index on public.payout_requests (child_id, status);

create table public.review_log (
  id bigserial primary key,
  family_id uuid not null,
  child_id uuid not null,
  entity_type text not null,
  entity_id uuid not null,
  action text not null,
  message text,
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now()
);
create index on public.review_log (entity_id);

-- ---------------------------------------------------------------------------
-- Interne Hilfsfunktionen
-- ---------------------------------------------------------------------------

create or replace function lh_private.today() returns date
language sql stable as $$ select (now() at time zone 'Europe/Vienna')::date $$;

create or replace function lh_private.my_family() returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select family_id from public.members where user_id = auth.uid()
$$;

create or replace function lh_private.my_role() returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select role from public.members where user_id = auth.uid()
$$;

create or replace function lh_private.can_see_child(p_family uuid, p_child uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.members m
    where m.user_id = auth.uid() and m.family_id = p_family
      and (m.role = 'parent' or m.user_id = p_child)
  )
$$;

grant execute on function lh_private.my_family(), lh_private.my_role(), lh_private.can_see_child(uuid, uuid), lh_private.today() to authenticated;

create or replace function lh_private.fail(p_message text, p_code text default 'LH') returns void
language plpgsql as $$
begin
  raise exception using errcode = 'P0001', message = p_message, hint = p_code;
end $$;

-- Aktueller Benutzer muss Elternteil sein; liefert die Familie.
create or replace function lh_private.require_parent() returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_family uuid;
begin
  select family_id into v_family from public.members where user_id = auth.uid() and role = 'parent';
  if v_family is null then perform lh_private.fail('Nur für Eltern erlaubt.', 'FORBIDDEN'); end if;
  return v_family;
end $$;

create or replace function lh_private.require_child() returns public.members
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v public.members;
begin
  select * into v from public.members where user_id = auth.uid() and role = 'child';
  if v.user_id is null then perform lh_private.fail('Nur im Kinderkonto möglich.', 'FORBIDDEN'); end if;
  return v;
end $$;

-- Elternteil derselben Familie wie das Kind?
create or replace function lh_private.require_parent_of(p_child uuid) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_family uuid;
begin
  v_family := lh_private.require_parent();
  if not exists (select 1 from public.members where user_id = p_child and family_id = v_family and role = 'child') then
    perform lh_private.fail('Dieses Kinderkonto gehört nicht zu deiner Familie.', 'FORBIDDEN');
  end if;
  return v_family;
end $$;

-- Kind selbst oder Elternteil der Familie.
create or replace function lh_private.require_child_or_parent(p_child uuid) returns uuid
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m public.members;
begin
  select * into m from public.members where user_id = auth.uid();
  if m.user_id is null then perform lh_private.fail('Nicht angemeldet.', 'FORBIDDEN'); end if;
  if m.role = 'child' and m.user_id = p_child then return m.family_id; end if;
  if m.role = 'parent' and exists (select 1 from public.members where user_id = p_child and family_id = m.family_id and role = 'child') then
    return m.family_id;
  end if;
  perform lh_private.fail('Kein Zugriff auf dieses Kinderkonto.', 'FORBIDDEN');
end $$;

create or replace function lh_private.current_rule(p_family uuid) returns public.reward_rules
language sql stable as $$
  select * from public.reward_rules where family_id = p_family order by version desc limit 1
$$;

create or replace function lh_private.grade_points(p_rule public.reward_rules, p_kind text, p_grade int) returns int
language sql immutable as $$
  select case when p_grade is null then null
              else coalesce((p_rule.grade_points -> p_kind ->> (p_grade - 1))::int, 0) end
$$;

create or replace function lh_private.log(p_family uuid, p_child uuid, p_type text, p_id uuid, p_action text, p_message text)
returns void language sql as $$
  insert into public.review_log (family_id, child_id, entity_type, entity_id, action, message, created_by)
  values (p_family, p_child, p_type, p_id, p_action, p_message, auth.uid())
$$;

-- Bucht Punkte ins Journal und aktualisiert das Guthaben in derselben Transaktion.
create or replace function lh_private.book(
  p_child uuid, p_kind text, p_points int, p_affects_level boolean,
  p_source_type text, p_source_id uuid, p_reason text, p_rule uuid, p_seconds int,
  p_reverses bigint default null
) returns bigint
language plpgsql as $$
declare w public.child_wallets; v_id bigint;
begin
  select * into w from public.child_wallets where child_id = p_child for update;
  if w.child_id is null then perform lh_private.fail('Kinderkonto nicht gefunden.'); end if;
  if w.balance + p_points < w.reserved then
    perform lh_private.fail('Diese Buchung würde reservierte Punkte unterschreiten. Bitte zuerst die offene Auszahlungsanfrage bearbeiten.', 'RESERVED');
  end if;
  update public.child_wallets
     set balance = balance + p_points,
         lifetime_points = lifetime_points + case when p_affects_level then p_points else 0 end
   where child_id = p_child;
  insert into public.ledger (family_id, child_id, kind, points, affects_level, source_type, source_id, reverses,
                             reason, rule_id, seconds, balance_after, created_by)
  values (w.family_id, p_child, p_kind, p_points, p_affects_level, p_source_type, p_source_id, p_reverses,
          p_reason, p_rule, p_seconds, w.balance + p_points, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- Rechnet bestätigte Lernsekunden in Punkte um. Restzeit bleibt erhalten (keine Rundung je Einheit,
-- kein Löschen am Tagesende, keine Obergrenze).
create or replace function lh_private.credit_time(p_child uuid, p_seconds int, p_session uuid, p_reason text)
returns int language plpgsql as $$
declare
  w public.child_wallets; r public.reward_rules; lr public.reward_rules; lg record;
  rem int := p_seconds; pts int := 0; need int; blocks int; v_bank int;
begin
  if p_seconds < 0 then perform lh_private.fail('Ungültige Lernzeit.'); end if;
  select * into w from public.child_wallets where child_id = p_child for update;
  -- Zuerst offene Restzeit unter älteren (besseren) Regeln auffüllen.
  for lg in select * from public.time_bank_legacy where child_id = p_child order by created_at, id loop
    exit when rem <= 0;
    select * into lr from public.reward_rules where id = lg.rule_id;
    need := lr.time_block_seconds - lg.seconds;
    if rem >= need then
      pts := pts + lr.time_points_per_block;
      rem := rem - need;
      delete from public.time_bank_legacy where id = lg.id;
    else
      update public.time_bank_legacy set seconds = seconds + rem where id = lg.id;
      rem := 0;
    end if;
  end loop;
  select * into r from public.reward_rules where id = w.bank_rule_id;
  v_bank := w.bank_seconds + rem;
  blocks := v_bank / r.time_block_seconds;
  pts := pts + blocks * r.time_points_per_block;
  v_bank := v_bank - blocks * r.time_block_seconds;
  update public.child_wallets set bank_seconds = v_bank where child_id = p_child;
  if p_session is not null then
    insert into public.time_credits (session_id, family_id, child_id, seconds, points, bank_after, rule_id)
    values (p_session, w.family_id, p_child, p_seconds, pts, v_bank, r.id);
  end if;
  if pts > 0 then
    perform lh_private.book(p_child, 'time', pts, true, case when p_session is null then 'rule_change' else 'session' end,
                            p_session, p_reason, r.id, p_seconds);
  end if;
  return pts;
end $$;

-- Aktive Intervalle einer Einheit (Pausen zählen nicht). Laufende Intervalle enden "jetzt".
create or replace function lh_private.session_intervals(p_session uuid)
returns table (s timestamptz, e timestamptz) language sql stable as $$
  with ev as (
    select kind, at, lead(at) over w as nxt, lead(kind) over w as nk
    from public.session_events where session_id = p_session
    window w as (order by at, seq)
  )
  select at, coalesce(nxt, now()) from ev
  where kind in ('start', 'resume') and (nk is null or nk in ('pause', 'stop'))
$$;

create or replace function lh_private.active_seconds(p_session uuid) returns int
language sql stable as $$
  select coalesce(floor(sum(extract(epoch from (e - s))))::int, 0) from lh_private.session_intervals(p_session) where e > s
$$;

-- Verteilt die Sekunden einer Einheit auf lokale Kalendertage (Europe/Vienna).
-- Bei Korrekturen wird proportional skaliert; die Summe bleibt exakt erhalten.
create or replace function lh_private.session_days(p_session uuid)
returns table (day date, seconds int) language sql stable as $$
  with sess as (
    select id, learn_date, coalesce(confirmed_seconds, measured_seconds, lh_private.active_seconds(id)) as total
    from public.sessions where id = p_session
  ),
  parts as (
    select (d)::date as day,
           extract(epoch from least(i.e, ((d + interval '1 day')::timestamp at time zone 'Europe/Vienna'))
                            - greatest(i.s, ((d)::timestamp at time zone 'Europe/Vienna')))::numeric as secs
    from lh_private.session_intervals(p_session) i,
         generate_series((i.s at time zone 'Europe/Vienna')::date::timestamp,
                         (i.e at time zone 'Europe/Vienna')::date::timestamp, interval '1 day') d
    where i.e > i.s
  ),
  per_day as (select day, sum(secs) secs from parts where secs > 0 group by day),
  tot as (select sum(secs) t from per_day),
  cum as (
    select p.day, sum(p.secs) over (order by p.day) as c_end, sum(p.secs) over (order by p.day) - p.secs as c_start
    from per_day p
  )
  select c.day, (round(c.c_end * s.total / nullif(t.t, 0)) - round(c.c_start * s.total / nullif(t.t, 0)))::int
  from cum c, sess s, tot t where t.t > 0
  union all
  select s.learn_date, s.total from sess s where not exists (select 1 from per_day)
$$;

-- Vorschlag für Lernaufgaben in Abhängigkeit vom Vorlauf (Beispiel bei 7 Tagen: 7/5/3/1 Tage vorher).
create or replace function lh_private.plan_steps(p_lead int)
returns table (step int, title text, minutes int) language sql immutable as $$
  select distinct on (o) o, t, m from (values
    (greatest(p_lead, 1), 'Überblick verschaffen', 20, 1),
    (greatest(round(p_lead * 5 / 7.0)::int, 1), 'Gezielt üben', 20, 2),
    (greatest(round(p_lead * 3 / 7.0)::int, 1), 'Selbst testen', 20, 3),
    (1, 'Kurz wiederholen', 10, 4)
  ) v(o, t, m, ord)
  order by o desc, ord desc
$$;

-- Plant künftige Vorschläge neu. Erledigte, eigene und vergangene Aufgaben bleiben unangetastet;
-- es entstehen nie rückwirkend offene Aufgaben.
create or replace function lh_private.regenerate_tasks(p_exam uuid) returns void
language plpgsql as $$
declare e public.exams; v_lead int; v_today date := lh_private.today();
begin
  select * into e from public.exams where id = p_exam;
  v_lead := coalesce(e.lead_days, (select default_lead_days from public.families where id = e.family_id));
  delete from public.exam_tasks
   where exam_id = p_exam and not custom and done_at is null and due_date >= v_today;
  if e.status <> 'planned' or e.exam_date <= v_today then return; end if;
  insert into public.exam_tasks (exam_id, family_id, child_id, due_date, title, minutes, step)
  select p_exam, e.family_id, e.child_id, e.exam_date - p.step, p.title, p.minutes, p.step
  from lh_private.plan_steps(v_lead) p
  where e.exam_date - p.step >= v_today
    and not exists (select 1 from public.exam_tasks t where t.exam_id = p_exam and t.step = p.step);
end $$;

-- Übernimmt die zehn Starttermine genau einmal pro Familie (idempotent über seed_key).
create or replace function lh_private.seed_initial_exams(p_child uuid) returns void
language plpgsql as $$
declare v_family uuid; r record;
begin
  select family_id into v_family from public.members where user_id = p_child;
  if (select exams_seeded_at from public.families where id = v_family for update) is not null then return; end if;
  for r in
    select * from (values
      ('2026-12-10'::date, 'BIOUB', 'test', 'Test'),
      ('2027-01-13'::date, 'GWB', 'test', 'Test'),
      ('2027-01-22'::date, 'M', 'schularbeit', 'Schularbeit'),
      ('2027-01-29'::date, 'D', 'schularbeit', 'Schularbeit 2'),
      ('2027-04-02'::date, 'M', 'schularbeit', 'Schularbeit'),
      ('2027-04-06'::date, 'E', 'schularbeit', 'Schularbeit 2'),
      ('2027-04-16'::date, 'D', 'schularbeit', 'Schularbeit 3'),
      ('2027-06-03'::date, 'E', 'schularbeit', 'Schularbeit 3'),
      ('2027-06-11'::date, 'D', 'schularbeit', 'Schularbeit 4'),
      ('2027-06-18'::date, 'M', 'schularbeit', 'Schularbeit')
    ) v(d, code, kind, title)
  loop
    insert into public.exams (family_id, child_id, subject_id, kind, title, exam_date, created_on, seed_key, source)
    select v_family, p_child, s.id, r.kind, r.title, r.d, lh_private.today(),
           'untis-' || r.d || '-' || r.code, 'Untis-Screenshots (Elternteil)'
    from public.subjects s where s.family_id = v_family and s.code = r.code
    on conflict (child_id, seed_key) do nothing;
  end loop;
  perform lh_private.regenerate_tasks(id) from public.exams where child_id = p_child and seed_key is not null;
  update public.families
     set exams_seeded_at = now(), exams_updated_at = now(), exams_update_source = 'Übernahme aus Untis-Screenshots (Elternteil)'
   where id = v_family;
end $$;

-- ---------------------------------------------------------------------------
-- Zugriffsregeln (nur Lesen; Schreiben ausschließlich über RPC)
-- ---------------------------------------------------------------------------

alter table public.families enable row level security;
alter table public.members enable row level security;
alter table public.reward_rules enable row level security;
alter table public.subjects enable row level security;
alter table public.child_wallets enable row level security;
alter table public.time_bank_legacy enable row level security;
alter table public.savings_goals enable row level security;
alter table public.exams enable row level security;
alter table public.exam_tasks enable row level security;
alter table public.sessions enable row level security;
alter table public.session_events enable row level security;
alter table public.session_corrections enable row level security;
alter table public.achievements enable row level security;
alter table public.photos enable row level security;
alter table public.ledger enable row level security;
alter table public.time_credits enable row level security;
alter table public.payout_requests enable row level security;
alter table public.review_log enable row level security;

create policy fam_read on public.families for select to authenticated using (id = lh_private.my_family());
create policy mem_read on public.members for select to authenticated using (family_id = lh_private.my_family());
create policy rules_read on public.reward_rules for select to authenticated using (family_id = lh_private.my_family());
create policy subj_read on public.subjects for select to authenticated using (family_id = lh_private.my_family());
create policy wallet_read on public.child_wallets for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy legacy_read on public.time_bank_legacy for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy goal_read on public.savings_goals for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy exam_read on public.exams for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy task_read on public.exam_tasks for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy sess_read on public.sessions for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy ev_read on public.session_events for select to authenticated using (
  exists (select 1 from public.sessions s where s.id = session_id and lh_private.can_see_child(s.family_id, s.child_id)));
create policy corr_read on public.session_corrections for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy ach_read on public.achievements for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy photo_read on public.photos for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy ledger_read on public.ledger for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy tc_read on public.time_credits for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy payout_read on public.payout_requests for select to authenticated using (lh_private.can_see_child(family_id, child_id));
create policy log_read on public.review_log for select to authenticated using (lh_private.can_see_child(family_id, child_id));

-- Clients erhalten nur Leserechte. Schreibrechte werden ausdrücklich entzogen.
revoke insert, update, delete, truncate on all tables in schema public from anon, authenticated;
revoke all on all tables in schema public from anon;
grant select on all tables in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- Privater Dateispeicher für Nachweise
-- ---------------------------------------------------------------------------

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('proofs', 'proofs', false, 6291456, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

-- Pfad: <family_id>/<child_id>/<photo_id>.<ext>
create policy proofs_read on storage.objects for select to authenticated using (
  bucket_id = 'proofs'
  and (storage.foldername(name))[1] = lh_private.my_family()::text
  and (lh_private.my_role() = 'parent' or (storage.foldername(name))[2] = auth.uid()::text)
);
create policy proofs_insert on storage.objects for insert to authenticated with check (
  bucket_id = 'proofs'
  and (storage.foldername(name))[1] = lh_private.my_family()::text
  and (lh_private.my_role() = 'parent' or (storage.foldername(name))[2] = auth.uid()::text)
);
-- Kinder dürfen nur noch nicht registrierte oder bereits entfernte eigene Dateien löschen.
create policy proofs_delete on storage.objects for delete to authenticated using (
  bucket_id = 'proofs'
  and (storage.foldername(name))[1] = lh_private.my_family()::text
  and (
    lh_private.my_role() = 'parent'
    or ((storage.foldername(name))[2] = auth.uid()::text
        and not exists (select 1 from public.photos p where p.path = name and p.deleted_at is null))
  )
);
