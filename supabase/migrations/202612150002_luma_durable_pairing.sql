-- This date encodes "until removed" for clients that require a finite timestamp.
-- Preserve session checks, row policies and the existing column grants.
begin;
alter table luma.pool_access drop constraint pool_access_check,
  add constraint pool_access_lifetime check (
    expires_at > created_at and (expires_at <= created_at + interval '30 days 5 minutes'
      or expires_at = timestamptz '9999-12-31 00:00:00+00'));
update luma.pool_access set expires_at = timestamptz '9999-12-31 00:00:00+00'
  where not revoked and expires_at > now();
-- The existing insert trigger reclaims expired records. Avoid exhausting
-- the per-user allowance after many cycles of linking and removing a pool.
create function luma.retire_pairing() returns trigger
language plpgsql set search_path = '' as $fn$
begin
  new.expires_at := greatest(new.created_at + interval '1 millisecond', now());
  return new;
end
$fn$;
revoke all on function luma.retire_pairing() from public, anon, authenticated;
create trigger retire_pairing before update of revoked on luma.pool_access
  for each row when (new.revoked) execute function luma.retire_pairing();
notify pgrst, 'reload schema';
commit;
select 'luma_pairing_migrated='||count(*) as result from luma.pool_access
  where not revoked and expires_at = timestamptz '9999-12-31 00:00:00+00';
