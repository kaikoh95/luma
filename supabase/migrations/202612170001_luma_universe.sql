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

notify pgrst, 'reload schema';
commit;
