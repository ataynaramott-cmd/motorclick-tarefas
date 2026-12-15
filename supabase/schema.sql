-- MotorClick CRM: banco compartilhado da equipe (rodar uma vez no SQL Editor do Supabase)

-- Quem pode criar login. Só e-mails desta lista conseguem se cadastrar e ver dados.
create table if not exists public.allowed_emails(
  email text primary key,
  name text,
  created_at timestamptz not null default now()
);

-- Cada registro do app (lead, venda, tarefa, pagamento, despesa...) é uma linha: kind + id + dados em JSON.
create table if not exists public.items(
  kind text not null,
  id text not null,
  data jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid default auth.uid(),
  primary key(kind,id)
);

-- Configurações gerais (meta de vendas, início do financeiro...).
create table if not exists public.settings(
  key text primary key,
  data jsonb,
  updated_at timestamptz not null default now()
);

create or replace function public.is_team() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists(select 1 from public.allowed_emails a where lower(a.email) = lower(coalesce(auth.jwt()->>'email','')));
$$;
revoke all on function public.is_team() from public, anon;
grant execute on function public.is_team() to authenticated;

alter table public.allowed_emails enable row level security;
alter table public.items enable row level security;
alter table public.settings enable row level security;

drop policy if exists team_all on public.items;
create policy team_all on public.items for all to authenticated using ((select public.is_team())) with check ((select public.is_team()));
drop policy if exists team_all on public.settings;
create policy team_all on public.settings for all to authenticated using ((select public.is_team())) with check ((select public.is_team()));
drop policy if exists team_read on public.allowed_emails;
create policy team_read on public.allowed_emails for select to authenticated using ((select public.is_team()));
drop policy if exists team_write on public.allowed_emails;
create policy team_write on public.allowed_emails for insert to authenticated with check ((select public.is_team()));
drop policy if exists team_delete on public.allowed_emails;
create policy team_delete on public.allowed_emails for delete to authenticated using ((select public.is_team()));

grant select, insert, update, delete on public.items, public.settings to authenticated;
grant select, insert, delete on public.allowed_emails to authenticated;
revoke all on public.items, public.settings, public.allowed_emails from anon;

create or replace function public.touch_updated_at() returns trigger language plpgsql set search_path = '' as $$
begin new.updated_at = now(); new.updated_by = auth.uid(); return new; end $$;
drop trigger if exists items_touch on public.items;
create trigger items_touch before update on public.items for each row execute function public.touch_updated_at();

-- Bloqueia cadastro de e-mail fora da lista (sem precisar de aprovação manual).
create or replace function public.only_allowed_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists(select 1 from public.allowed_emails a where lower(a.email) = lower(new.email)) then
    raise exception 'Este e-mail não está liberado para a equipe MotorClick.';
  end if;
  return new;
end $$;
drop trigger if exists only_allowed_signup on auth.users;
create trigger only_allowed_signup before insert on auth.users for each row execute function public.only_allowed_signup();

-- Atualização ao vivo entre os computadores da equipe.
do $$ begin
  begin alter publication supabase_realtime add table public.items; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.settings; exception when duplicate_object then null; end;
end $$;
alter table public.items replica identity full;
