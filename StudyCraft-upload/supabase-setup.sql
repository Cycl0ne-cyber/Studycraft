-- StudyCraft online: run this once in Supabase (SQL Editor > New query > paste > Run).
-- Safe to run again; it only adds what's missing.

-- People's extra details (sign-in itself is handled by Supabase Auth)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text,
  approved boolean not null default false,
  disabled boolean not null default false,
  created_at timestamptz not null default now()
);

-- Study sites
create table if not exists public.projects (
  id text primary key,
  owner uuid not null references auth.users(id) on delete cascade,
  title text not null default 'Untitled',
  meta jsonb not null default '{}'::jsonb,
  data jsonb not null,
  updated_at timestamptz not null default now()
);
create index if not exists projects_owner_idx on public.projects (owner, updated_at desc);

-- AI messages used per person per day (UTC)
create table if not exists public.usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  count int not null default 0,
  primary key (user_id, day)
);

-- Invite codes
create table if not exists public.invites (
  code text primary key,
  uses_left int not null default 30,
  note text not null default '',
  created_at timestamptz not null default now()
);

-- Lock every table: only the StudyCraft server (service key) can read or write.
alter table public.profiles enable row level security;
alter table public.projects enable row level security;
alter table public.usage enable row level security;
alter table public.invites enable row level security;

-- Count one AI message. Returns the new count, -1 if this person is at their limit,
-- or -2 if everyone together has hit the daily total.
create or replace function public.use_ai(p_user uuid, p_limit int, p_total int)
returns int language plpgsql security definer set search_path = public as $$
declare
  d date := (now() at time zone 'utc')::date;
  total int;
  c int;
begin
  select coalesce(sum(count), 0) into total from usage where day = d;
  if total >= p_total then return -2; end if;
  insert into usage (user_id, day, count) values (p_user, d, 1)
  on conflict (user_id, day) do update set count = usage.count + 1 where usage.count < p_limit
  returning count into c;
  if c is null then return -1; end if;
  return c;
end $$;

-- Give a message back when the AI failed (busy / error)
create or replace function public.refund_ai(p_user uuid)
returns void language sql security definer set search_path = public as $$
  update usage set count = greatest(count - 1, 0)
  where user_id = p_user and day = (now() at time zone 'utc')::date;
$$;

-- Use up one invite. Returns true if the code was valid.
create or replace function public.use_invite(p_code text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update invites set uses_left = uses_left - 1 where code = upper(p_code) and uses_left > 0;
  return found;
end $$;

create or replace function public.return_invite(p_code text)
returns void language sql security definer set search_path = public as $$
  update invites set uses_left = uses_left + 1 where code = upper(p_code);
$$;

-- Only the server may call these.
revoke all on function public.use_ai(uuid, int, int) from public, anon, authenticated;
revoke all on function public.refund_ai(uuid) from public, anon, authenticated;
revoke all on function public.use_invite(text) from public, anon, authenticated;
revoke all on function public.return_invite(text) from public, anon, authenticated;

-- ...and give the server (the secret key's "service_role") access. Newer Supabase projects don't do this automatically.
grant usage on schema public to service_role;
grant select, insert, update, delete on public.profiles, public.projects, public.usage, public.invites to service_role;
grant execute on function public.use_ai(uuid, int, int) to service_role;
grant execute on function public.refund_ai(uuid) to service_role;
grant execute on function public.use_invite(text) to service_role;
grant execute on function public.return_invite(text) to service_role;

-- Private storage for uploaded photos and PDFs
insert into storage.buckets (id, name, public) values ('files', 'files', false)
on conflict (id) do nothing;

-- A first invite code to get started (change or delete it later from the StudyCraft admin page)
insert into public.invites (code, uses_left, note) values ('WELCOME-' || upper(substr(md5(random()::text), 1, 6)), 30, 'First code')
on conflict do nothing;
