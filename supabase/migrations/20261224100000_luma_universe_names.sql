begin;
-- The names of the Universes in a linked graph, sealed under the graph's key for one version of it.
-- A row without names works as before, and reading it needs no new grant.
alter table luma.universe add column names text null
  check (length(names) between 38 and 65536 and names ~ '^[A-Za-z0-9_-]+$');
grant insert (names), update (names) on luma.universe to authenticated;
commit;
