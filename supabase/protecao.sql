-- Proteção contra perda de dados (16/12/2026)
-- 1) Histórico de alterações: toda criação, mudança ou exclusão em items guarda a versão anterior.
create table if not exists public.items_history(
  hid bigserial primary key,
  kind text not null,
  id text not null,
  op text not null,
  old_data jsonb,
  new_data jsonb,
  changed_at timestamptz not null default now(),
  changed_by uuid default auth.uid(),
  changed_email text default (auth.jwt()->>'email')
);
create index if not exists items_history_kind_id on public.items_history(kind,id,changed_at desc);
create index if not exists items_history_op on public.items_history(op,kind,changed_at desc);

create or replace function public.items_audit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.kind,old.kind) = 'activity' then return null; end if;
  if tg_op = 'DELETE' then
    insert into public.items_history(kind,id,op,old_data) values(old.kind,old.id,'DELETE',old.data);
  elsif tg_op = 'UPDATE' then
    if new.data is distinct from old.data then
      insert into public.items_history(kind,id,op,old_data,new_data) values(new.kind,new.id,'UPDATE',old.data,new.data);
    end if;
  else
    insert into public.items_history(kind,id,op,new_data) values(new.kind,new.id,'INSERT',new.data);
  end if;
  return null;
end $$;
drop trigger if exists items_audit on public.items;
create trigger items_audit after insert or update or delete on public.items for each row execute function public.items_audit();

alter table public.items_history enable row level security;
drop policy if exists team_read on public.items_history;
create policy team_read on public.items_history for select to authenticated using ((select public.is_team()));
revoke all on public.items_history from anon;
grant select on public.items_history to authenticated;

-- 2) Cópia diária automática dentro do banco (30 dias) + limpeza do histórico com mais de 1 ano.
create table if not exists public.backups(
  day date primary key,
  created_at timestamptz not null default now(),
  counts jsonb,
  data jsonb not null
);
alter table public.backups enable row level security;
drop policy if exists team_read on public.backups;
create policy team_read on public.backups for select to authenticated using ((select public.is_team()));
revoke all on public.backups from anon;
grant select on public.backups to authenticated;

create or replace function public.make_backup() returns void
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.backups(day,counts,data)
  select current_date,
         (select coalesce(jsonb_object_agg(kind,n),'{}') from (select kind,count(*) n from public.items group by kind) c),
         jsonb_build_object('items',(select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'id',id,'data',data)),'[]') from public.items),
                            'settings',(select coalesce(jsonb_agg(jsonb_build_object('key',key,'data',data)),'[]') from public.settings))
  on conflict (day) do update set created_at=now(),counts=excluded.counts,data=excluded.data;
  delete from public.backups where day < current_date - 30;
  delete from public.items_history where changed_at < now() - interval '365 days';
end $$;
revoke all on function public.make_backup() from public, anon;
grant execute on function public.make_backup() to authenticated;

create extension if not exists pg_cron;
select cron.unschedule('motorclick-backup') where exists (select 1 from cron.job where jobname='motorclick-backup');
select cron.schedule('motorclick-backup','0 6 * * *','select public.make_backup()');  -- 06:00 UTC = 03:00 Brasília
select public.make_backup();
select (select count(*) from public.items_history) hist, (select string_agg(day::text||' '||counts::text,', ') from public.backups) backups, (select count(*) from cron.job where jobname='motorclick-backup') cron;
