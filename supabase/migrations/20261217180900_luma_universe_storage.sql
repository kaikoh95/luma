-- Apply after Supabase Storage starts, using the project database owner.
begin;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('luma-universe', 'luma-universe', false, 26214428, array['application/octet-stream'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create or replace function luma.universe_object(bucket text, path text) returns boolean
language sql stable security invoker set search_path = ''
as $fn$
  select bucket = 'luma-universe'
    and path ~ ('^' || auth.uid()::text || '/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$')
    and luma.session_active();
$fn$;
revoke all on function luma.universe_object(text, text) from public, anon, authenticated;
grant execute on function luma.universe_object(text, text) to authenticated;
drop policy if exists luma_universe_read on storage.objects;
create policy luma_universe_read on storage.objects for select to authenticated
  using (luma.universe_object(bucket_id, name));
drop policy if exists luma_universe_upload on storage.objects;
create policy luma_universe_upload on storage.objects for insert to authenticated
  with check (luma.universe_object(bucket_id, name));
drop policy if exists luma_universe_remove on storage.objects;
create policy luma_universe_remove on storage.objects for delete to authenticated
  using (luma.universe_object(bucket_id, name));
-- Other apps may have broader policies in a shared project.
drop policy if exists luma_universe_account_boundary on storage.objects;
create policy luma_universe_account_boundary on storage.objects as restrictive for all
  using (bucket_id <> 'luma-universe' or
    (case when current_user = 'authenticated' then luma.universe_object(bucket_id, name) else false end))
  with check (bucket_id <> 'luma-universe' or
    (case when current_user = 'authenticated' then luma.universe_object(bucket_id, name) else false end));
drop policy if exists luma_universe_immutable on storage.objects;
create policy luma_universe_immutable on storage.objects as restrictive for update
  using (bucket_id <> 'luma-universe') with check (bucket_id <> 'luma-universe');
commit;
