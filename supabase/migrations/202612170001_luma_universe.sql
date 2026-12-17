begin;
-- The account graph is an atomic ciphertext document. Search, edges, labels,
-- machine IDs, settings and source metadata are visible only after decryption.
create table luma.universe (
  account_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  version uuid not null,
  ciphertext text not null check (length(ciphertext) between 38 and 4194304 and ciphertext ~ '^[A-Za-z0-9_-]+$')
);
alter table luma.universe enable row level security;
revoke all on luma.universe from public, anon, authenticated;
grant select, insert (version, ciphertext), update (version, ciphertext) on luma.universe to authenticated;
create policy universe_account on luma.universe to authenticated
  using (account_id = (select auth.uid()) and (select luma.session_active()))
  with check (account_id = (select auth.uid()) and (select luma.session_active()));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('luma-universe', 'luma-universe', false, 26214428, array['application/octet-stream']);

create function luma.universe_object(bucket text, path text) returns boolean
language sql stable security invoker set search_path = ''
as $fn$
  select bucket = 'luma-universe'
    and path ~ ('^' || auth.uid()::text || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    and luma.session_active();
$fn$;
revoke all on function luma.universe_object(text, text) from public, anon, authenticated;
grant execute on function luma.universe_object(text, text) to authenticated;
create policy luma_universe_read on storage.objects for select to authenticated
  using (luma.universe_object(bucket_id, name));
create policy luma_universe_upload on storage.objects for insert to authenticated
  with check (luma.universe_object(bucket_id, name));
create policy luma_universe_remove on storage.objects for delete to authenticated
  using (luma.universe_object(bucket_id, name));
-- Other apps may have broader policies in a shared project.
create policy luma_universe_account_boundary on storage.objects as restrictive for all
  using (bucket_id <> 'luma-universe' or
    (case when current_user = 'authenticated' then luma.universe_object(bucket_id, name) else false end))
  with check (bucket_id <> 'luma-universe' or
    (case when current_user = 'authenticated' then luma.universe_object(bucket_id, name) else false end));
create policy luma_universe_immutable on storage.objects as restrictive for update
  using (bucket_id <> 'luma-universe') with check (bucket_id <> 'luma-universe');
notify pgrst, 'reload schema';
commit;
