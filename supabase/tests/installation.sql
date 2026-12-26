-- Checks for a fresh install. Synthetic test writes are rolled back. An exception fails the CLI command.
do $test$
declare
  grants_table regclass := 'luma.pool_access'::regclass;
  session_check regprocedure := 'luma.session_active()'::regprocedure;
begin
  if not (select relrowsecurity from pg_class where oid = grants_table) then
    raise exception 'pool_access must use row-level security';
  end if;

  if has_schema_privilege('anon', 'luma', 'usage')
     or has_table_privilege('anon', grants_table, 'select')
     or has_function_privilege('anon', session_check, 'execute') then
    raise exception 'Anonymous access must remain disabled';
  end if;

  if not has_schema_privilege('authenticated', 'luma', 'usage')
     or not has_function_privilege('authenticated', session_check, 'execute')
     or not has_table_privilege('authenticated', grants_table, 'select')
     or not has_column_privilege('authenticated', grants_table, 'grant_id', 'insert')
     or not has_column_privilege('authenticated', grants_table, 'expires_at', 'insert')
     or not has_column_privilege('authenticated', grants_table, 'revoked', 'update') then
    raise exception 'The portal needs permission to list, register and revoke grants';
  end if;

  if has_column_privilege('authenticated', grants_table, 'account_id', 'insert')
     or has_column_privilege('authenticated', grants_table, 'account_id', 'update')
     or has_column_privilege('authenticated', grants_table, 'expires_at', 'update')
     or has_table_privilege('authenticated', grants_table, 'delete') then
    raise exception 'Account ownership and expiry must stay under database control';
  end if;

  if (select count(*) from pg_policy
        where polrelid = grants_table
          and polname in ('read_own', 'link_own', 'revoke_own')
          and 'authenticated'::regrole = any (polroles)) <> 3 then
    raise exception 'Missing authenticated pairing policies';
  end if;

  if not exists (select 1 from pg_constraint
                  where conrelid = grants_table and conname = 'pool_access_lifetime' and convalidated)
     or (select count(*) from pg_trigger
          where tgrelid = grants_table and tgenabled in ('O', 'A')
            and tgname in ('limit_entries', 'retire_pairing')) <> 2 then
    raise exception 'Incomplete durable pairing migration';
  end if;
end
$test$;

-- Synthetic accounts are limited to this transaction.
begin;
insert into auth.users (id) values
  ('00000000-0000-4000-8000-000000000101'),
  ('00000000-0000-4000-8000-000000000102');
insert into auth.sessions (id, user_id) values
  ('00000000-0000-4000-8000-000000000201', '00000000-0000-4000-8000-000000000101'),
  ('00000000-0000-4000-8000-000000000202', '00000000-0000-4000-8000-000000000102');
grant select, insert, update, delete on storage.objects to authenticated;
grant usage on schema storage to authenticated;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000101","session_id":"00000000-0000-4000-8000-000000000201","role":"authenticated"}', true);
insert into luma.universe (version, ciphertext)
values ('00000000-0000-4000-8000-000000000301', repeat('A', 40));
update luma.universe set version = '00000000-0000-4000-8000-000000000302';
-- The row above was written without names. Sealed names are one more column of the same row.
update luma.universe set names = repeat('A', 40);
insert into storage.objects (bucket_id, name)
values ('luma-universe', '00000000-0000-4000-8000-000000000101/00000000-0000-4000-8000-000000000401');

do $test$
begin
  if not exists (select 1 from luma.universe where version = '00000000-0000-4000-8000-000000000302')
     or (select count(*) from storage.objects where bucket_id = 'luma-universe') <> 1
     or has_column_privilege('authenticated', 'luma.universe', 'account_id', 'update')
     or has_table_privilege('anon','luma.universe','select') then
    raise exception 'Universe owner permissions failed';
  end if;
  if not has_column_privilege('authenticated', 'luma.universe', 'names', 'insert')
     or not has_column_privilege('authenticated', 'luma.universe', 'names', 'update')
     or not exists (select 1 from luma.universe where names = repeat('A', 40)) then
    raise exception 'Sealed Universe names cannot be written';
  end if;
  begin
    update luma.universe set names = 'not sealed';
    raise exception 'Malformed Universe names allowed';
  exception when check_violation then null;
  end;
  begin
    update luma.universe set names = repeat('A', 65537);
    raise exception 'Oversized Universe names allowed';
  exception when check_violation then null;
  end;
  begin
    insert into storage.objects (bucket_id, name)
    values ('luma-universe', '00000000-0000-4000-8000-000000000102/00000000-0000-4000-8000-000000000401');
    raise exception 'Cross-account Storage upload allowed';
  exception when insufficient_privilege then null;
  end;
  update storage.objects set metadata = '{}' where bucket_id = 'luma-universe';
  if found then raise exception 'Universe objects must be immutable'; end if;
end
$test$;

select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000102","session_id":"00000000-0000-4000-8000-000000000202","role":"authenticated"}', true);
do $test$
begin
  if exists (select 1 from luma.universe) or exists (select 1 from storage.objects where bucket_id = 'luma-universe') then
    raise exception 'Another account could see Universe ciphertext';
  end if;
  update luma.universe set ciphertext = repeat('B', 40);
  if found then raise exception 'Another account could change Universe'; end if;
end
$test$;

reset role;
delete from auth.sessions where id = '00000000-0000-4000-8000-000000000201';
do $test$
begin
  if not exists (select 1 from storage.buckets where id = 'luma-universe' and not public
     and file_size_limit = 26214428 and allowed_mime_types = array['application/octet-stream']) then
    raise exception 'Universe original bucket allows unexpected access or object types';
  end if;
end
$test$;

set local role authenticated;
select set_config('request.jwt.claims',
  '{"sub":"00000000-0000-4000-8000-000000000101","session_id":"00000000-0000-4000-8000-000000000201","role":"authenticated"}', true);
do $test$
begin
  if exists (select 1 from luma.universe) or exists (select 1 from storage.objects where bucket_id = 'luma-universe') then
    raise exception 'Revoked session could access Universe';
  end if;
end
$test$;
rollback;

-- Invitation mails: only the function's role counts them, and a second one at once waits.
do $test$
declare
  sent regclass := 'luma.invite_mail'::regclass;
  take regprocedure := 'luma.invite_mail_take(text)'::regprocedure;
begin
  if not (select relrowsecurity from pg_class where oid = sent) then
    raise exception 'invite_mail must use row-level security';
  end if;
  if has_table_privilege('anon', sent, 'select,insert,update,delete')
     or has_table_privilege('authenticated', sent, 'select,insert,update,delete')
     or has_function_privilege('anon', take, 'execute')
     or has_function_privilege('authenticated', take, 'execute') then
    raise exception 'Accounts must not reach the invitation mail limits';
  end if;
  if not has_schema_privilege('service_role', 'luma', 'usage')
     or not has_function_privilege('service_role', take, 'execute') then
    raise exception 'The invitation function cannot count its mails';
  end if;
end
$test$;

begin;
set local role service_role;
do $test$
begin
  if luma.invite_mail_take(repeat('a', 64)) <> 'ok' or luma.invite_mail_take(repeat('a', 64)) <> 'soon' then
    raise exception 'A second invitation mail at once must wait';
  end if;
  if luma.invite_mail_take(repeat('b', 64)) <> 'ok' then
    raise exception 'Another owner must not wait';
  end if;
end
$test$;
rollback;
