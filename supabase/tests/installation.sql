-- Read-only checks for a fresh install. An exception fails the CLI command.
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
