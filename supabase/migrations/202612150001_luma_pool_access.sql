-- Install once in the shared Supabase project. No changes to other apps.
-- The portal also requires a live coordinator route bound to the exact user.
-- The opaque grant ID is minted by the portal after coordinator confirmation.
begin;
create schema luma;
revoke all on schema luma from public, anon, authenticated;
grant usage on schema luma to authenticated;

create table luma.pool_access (
  grant_id text primary key check (grant_id ~ '^[0-9a-f]{32}$'),
  account_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked boolean not null default false,
  check (expires_at > created_at and expires_at <= created_at + interval '30 days 5 minutes')
);
create index pool_access_by_account on luma.pool_access(account_id, expires_at);
alter table luma.pool_access enable row level security;
revoke all on luma.pool_access from public, anon, authenticated;
grant select on luma.pool_access to authenticated;
grant insert (grant_id,expires_at) on luma.pool_access to authenticated;
grant update (revoked) on luma.pool_access to authenticated;

-- Never expose session records. The predicate only checks the current JWT.
create function luma.session_active() returns boolean
language sql stable security definer set search_path = ''
as $fn$
  select exists (
    select 1 from auth.sessions s
    where s.id = (auth.jwt()->>'session_id')::uuid
    and s.user_id = auth.uid()
    and (s.not_after is null or s.not_after > now())
  )
$fn$;
revoke all on function luma.session_active() from public, anon, authenticated;
grant execute on function luma.session_active() to authenticated;

create policy read_own on luma.pool_access for select to authenticated
using (account_id = (select auth.uid()) and (select luma.session_active()));
create policy link_own on luma.pool_access for insert to authenticated
with check (account_id = (select auth.uid()) and not revoked and (select luma.session_active()));
create policy revoke_own on luma.pool_access for update to authenticated
using (account_id = (select auth.uid()) and not revoked and (select luma.session_active()))
with check (account_id = (select auth.uid()) and revoked and (select luma.session_active()));

-- Limit storage even when a user calls the Data API directly. An inserted
-- row alone never authorizes a machine, a route or a transcript.
create function luma.limit_entries() returns trigger
language plpgsql security definer set search_path = ''
as $fn$
begin
  if new.account_id is distinct from auth.uid() or not luma.session_active() then
    raise exception 'Sign in again' using errcode='42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('luma.pool_access.' || new.account_id::text, 0));
  delete from luma.pool_access where account_id = new.account_id and expires_at <= now();
  if (select count(*) from luma.pool_access where account_id = new.account_id) >= 256 then
    raise exception 'Too many registrations';
  end if;
  return new;
end
$fn$;
revoke all on function luma.limit_entries() from public, anon, authenticated;
create trigger limit_entries before insert on luma.pool_access
for each row execute function luma.limit_entries();
notify pgrst, 'reload schema';
commit;
