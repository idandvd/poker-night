-- Poker nights storage, in its own "poker" schema of the Personal Supabase project.
-- No sign-in (Idan's choice, like the Eilat site): anyone with the site's address can read and save,
-- through the public.poker_* functions below. The tables themselves are closed to the browser, and
-- poker.history keeps every previous version, so a bad or malicious save can always be undone by hand.
-- Safe to run again (everything is "if not exists" / "or replace").

create schema if not exists poker;

-- One row per document: settings / player / night / payment, each a JSON object.
create table if not exists poker.docs (
  kind text not null check (kind in ('settings', 'player', 'night', 'payment')),
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (kind, id)
);
alter table poker.docs enable row level security;

-- Every change keeps the previous version, so nothing is ever really lost.
-- Not reachable from the site; restore from the Supabase SQL editor.
create table if not exists poker.history (
  seq bigint generated always as identity primary key,
  kind text not null,
  id text not null,
  old_data jsonb,
  new_data jsonb,
  changed_at timestamptz not null default now(),
  changed_by text
);
alter table poker.history enable row level security;

revoke all on schema poker from public, anon, authenticated;
revoke all on all tables in schema poker from public, anon, authenticated;

create or replace function poker.log_change() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.data is not distinct from new.data then
    return null;
  end if;
  insert into poker.history (kind, id, old_data, new_data, changed_by)
  values (
    case when tg_op = 'DELETE' then old.kind else new.kind end,
    case when tg_op = 'DELETE' then old.id else new.id end,
    case when tg_op = 'INSERT' then null else old.data end,
    case when tg_op = 'DELETE' then null else new.data end,
    coalesce(auth.jwt() ->> 'email', auth.role())
  );
  return null;
end $$;

drop trigger if exists docs_history on poker.docs;
create trigger docs_history after insert or update or delete on poker.docs
  for each row execute function poker.log_change();

-- The first version had a Google sign-in check; removed.
drop function if exists public.poker_me();
drop function if exists poker.is_owner();
drop table if exists poker.owners;

-- All documents, as a JSON array of {kind, id, data, updated_at}.
create or replace function public.poker_list() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select jsonb_agg(jsonb_build_object('kind', d.kind, 'id', d.id, 'data', d.data, 'updated_at', d.updated_at))
       from poker.docs d),
    '[]'::jsonb)
$$;

-- Save changed documents and remove deleted ones in one call.
-- p_put: [{kind, id, data}], p_del: [{kind, id}]
create or replace function public.poker_save(p_put jsonb default '[]', p_del jsonb default '[]') returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
begin
  for r in select value from jsonb_array_elements(coalesce(p_put, '[]'::jsonb)) loop
    insert into poker.docs (kind, id, data, updated_at)
    values (r ->> 'kind', r ->> 'id', r -> 'data', now())
    on conflict (kind, id) do update set data = excluded.data, updated_at = now();
  end loop;
  for r in select value from jsonb_array_elements(coalesce(p_del, '[]'::jsonb)) loop
    delete from poker.docs where kind = r ->> 'kind' and id = r ->> 'id';
  end loop;
  return now();
end $$;

-- A free Supabase project pauses after a quiet week; GitHub pings this every day.
-- A bare "select 1" did not count as activity (the project was paused on 17/12/2026 despite the pings),
-- so the ping writes a row and reads the documents.
create table if not exists poker.pings (
  day date primary key,
  count int not null default 1,
  last_at timestamptz not null default now()
);
alter table poker.pings enable row level security;
revoke all on poker.pings from public, anon, authenticated;

drop function if exists public.poker_ping();
create or replace function public.poker_ping() returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  insert into poker.pings (day) values (current_date)
  on conflict (day) do update set count = poker.pings.count + 1, last_at = now();
  delete from poker.pings where day < current_date - 60;
  select count(*) into n from poker.docs;
  return n;
end $$;

revoke execute on function public.poker_list(), public.poker_save(jsonb, jsonb), public.poker_ping() from public;
grant execute on function public.poker_list(), public.poker_save(jsonb, jsonb), public.poker_ping() to anon, authenticated;

-- Starting data (settings + the players list) was inserted once by hand, not kept in this public file.
-- Without it the app starts with made-up players (DEFAULT_PLAYERS in logic.js) that can be renamed in Settings.
