-- Poker nights storage, in its own "poker" schema of the Personal Supabase project.
-- The site never reads the tables directly: it calls the public.poker_* functions below,
-- which only work for a signed-in owner listed in poker.owners.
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

-- Who may use the app (Google sign-in email).
create table if not exists poker.owners (email text primary key);
alter table poker.owners enable row level security;
-- Add the owner once, by hand (not kept in this public file):
-- insert into poker.owners (email) values ('<google email>') on conflict do nothing;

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
    auth.jwt() ->> 'email'
  );
  return null;
end $$;

drop trigger if exists docs_history on poker.docs;
create trigger docs_history after insert or update or delete on poker.docs
  for each row execute function poker.log_change();

create or replace function poker.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from poker.owners o where o.email = lower(coalesce(auth.jwt() ->> 'email', ''))
  )
$$;

-- Who am I, and may I use the app?
create or replace function public.poker_me() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('email', auth.jwt() ->> 'email', 'owner', poker.is_owner())
$$;

-- All documents, as a JSON array of {kind, id, data, updated_at}.
create or replace function public.poker_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not poker.is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  return coalesce(
    (select jsonb_agg(jsonb_build_object('kind', d.kind, 'id', d.id, 'data', d.data, 'updated_at', d.updated_at))
       from poker.docs d),
    '[]'::jsonb);
end $$;

-- Save changed documents and remove deleted ones in one call.
-- p_put: [{kind, id, data}], p_del: [{kind, id}]
create or replace function public.poker_save(p_put jsonb default '[]', p_del jsonb default '[]') returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
begin
  if not poker.is_owner() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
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

-- A free Supabase project pauses after a quiet week; GitHub pings this every few days.
create or replace function public.poker_ping() returns int
language sql stable security definer set search_path = '' as $$
  select 1
$$;

revoke execute on function public.poker_me(), public.poker_list(), public.poker_save(jsonb, jsonb), public.poker_ping()
  from public, anon, authenticated;
grant execute on function public.poker_me(), public.poker_list(), public.poker_save(jsonb, jsonb) to authenticated;
grant execute on function public.poker_ping() to anon, authenticated;

-- Starting data (settings + the players list) was inserted once by hand, not kept in this public file.
-- Without it the app starts with made-up players (DEFAULT_PLAYERS in logic.js) that can be renamed in Settings.
