begin;

-- One row for each invitation mail, kept for a day, for limits that outlast a restart of the portal. The owner is a
-- hash. No address is stored.
create table luma.invite_mail (
  owner text not null check (owner ~ '^[a-f0-9]{64}$'),
  at timestamptz not null default now()
);
create index invite_mail_at on luma.invite_mail (at);
alter table luma.invite_mail enable row level security;
revoke all on luma.invite_mail from public, anon, authenticated, service_role;

-- 'ok', or which limit stood in the way: thirty seconds after an owner's last mail, twenty a day for an owner, fifty an
-- hour for everyone together. A refused call changes nothing.
create function luma.invite_mail_take(p_owner text) returns text
language plpgsql security definer set search_path = '' as $$
begin
  perform pg_advisory_xact_lock(hashtext('luma.invite_mail'));
  delete from luma.invite_mail where at <= now() - interval '24 hours';
  if exists (select 1 from luma.invite_mail where owner = p_owner and at > now() - interval '30 seconds') then
    return 'soon';
  end if;
  if (select count(*) from luma.invite_mail where owner = p_owner) >= 20 then
    return 'day';
  end if;
  if (select count(*) from luma.invite_mail where at > now() - interval '1 hour') >= 50 then
    return 'busy';
  end if;
  insert into luma.invite_mail (owner) values (p_owner);
  return 'ok';
end
$$;
revoke all on function luma.invite_mail_take(text) from public, anon, authenticated, service_role;
grant execute on function luma.invite_mail_take(text) to service_role;
grant usage on schema luma to service_role;
notify pgrst, 'reload schema';

commit;
