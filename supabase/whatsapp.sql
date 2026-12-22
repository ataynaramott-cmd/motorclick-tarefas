-- Piloto: conversas do WhatsApp dentro do CRM (API oficial). Rodar uma vez no SQL Editor, depois do schema.sql.
-- A equipe só lê estas tabelas; toda gravação passa pelas funções abaixo.

create table if not exists public.wa_numbers(
  id text primary key,                 -- phone_number_id informado pelo provedor
  phone text not null,                 -- número da empresa, só dígitos (55 + DDD + número)
  member_id text,                      -- vendedor (S.members.id)
  label text,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.wa_chats(
  id uuid primary key default gen_random_uuid(),
  number_id text not null references public.wa_numbers(id),
  customer text not null,              -- telefone do cliente ou identificador do WhatsApp
  phone_key text,                      -- DDD + 8 últimos dígitos, para achar o lead
  name text,
  lead_id text,
  unread int not null default 0,
  last_in_at timestamptz,              -- abre a janela de 24 horas
  last_at timestamptz,
  last_text text,
  created_at timestamptz not null default now(),
  unique(number_id,customer)
);
create index if not exists wa_chats_lead on public.wa_chats(lead_id);
create index if not exists wa_chats_key on public.wa_chats(phone_key);
create table if not exists public.wa_messages(
  id uuid primary key default gen_random_uuid(),
  chat_id uuid not null references public.wa_chats(id) on delete cascade,
  wa_id text unique,                   -- código da mensagem no WhatsApp
  dir text not null check(dir in ('in','out')),
  src text not null default 'api' check(src in ('api','phone','history')),
  type text not null default 'text',
  body text not null default '',
  status text,                         -- sending, sent, delivered, read, failed, unknown
  error text,
  by_email text,
  sent_at timestamptz not null default now()
);
create index if not exists wa_messages_chat on public.wa_messages(chat_id,sent_at);
-- confirmação de entrega que chega antes de o envio terminar de ser gravado
create table if not exists public.wa_early_status(wa_id text primary key, status text not null, error text, at timestamptz not null default now());

alter table public.wa_numbers enable row level security;
alter table public.wa_chats enable row level security;
alter table public.wa_messages enable row level security;
alter table public.wa_early_status enable row level security;
revoke all on public.wa_numbers, public.wa_chats, public.wa_messages, public.wa_early_status from anon, authenticated;
grant select on public.wa_numbers, public.wa_chats, public.wa_messages to authenticated;
drop policy if exists team_read on public.wa_numbers;
create policy team_read on public.wa_numbers for select to authenticated using ((select public.is_team()));
drop policy if exists team_read on public.wa_chats;
create policy team_read on public.wa_chats for select to authenticated using ((select public.is_team()));
drop policy if exists team_read on public.wa_messages;
create policy team_read on public.wa_messages for select to authenticated using ((select public.is_team()));

-- 55 e nono dígito opcionais: (44) 99999-0000, 5544999990000 e 554499990000 dão a mesma chave
create or replace function public.wa_key(p text) returns text language sql immutable set search_path = '' as $$
  with a as (select regexp_replace(coalesce(p,''),'\D','','g') d),
       b as (select case when length(d) in (12,13) and left(d,2)='55' then substr(d,3) else d end d from a)
  select case when length(d) in (10,11) then left(d,2)||right(d,8) when length(d)>=8 then d end from b;
$$;

create or replace function public.wa_rank(s text) returns int language sql immutable set search_path = '' as $$
  select case s when 'sending' then 0 when 'unknown' then 1 when 'sent' then 2 when 'failed' then 3 when 'delivered' then 4 when 'read' then 5 else 0 end;
$$;

-- grava uma mensagem (repetida = ignorada) e atualiza a conversa
create or replace function public.wa_store(p_number text, p_customer text, p_name text, m jsonb, p_dir text, p_src text) returns boolean
language plpgsql security definer set search_path = '' as $$
declare c public.wa_chats; k text; lid text; n int; t text := coalesce(m->>'type','text'); b text; at timestamptz; ins int;
begin
  if coalesce(p_customer,'')='' or coalesce(m->>'id','')='' or t in ('reaction','errors') then return false; end if;
  k := case when p_customer ~ '^\+?\d+$' then public.wa_key(p_customer) end;
  at := least(coalesce(to_timestamp((m->>'timestamp')::double precision),now()),now());
  b := case t when 'text' then m#>>'{text,body}' when 'button' then m#>>'{button,text}'
    when 'interactive' then coalesce(m#>>'{interactive,button_reply,title}',m#>>'{interactive,list_reply,title}')
    else coalesce(m->t->>'caption',m->t->>'filename') end;
  insert into public.wa_chats(number_id,customer,phone_key,name) values(p_number,p_customer,k,nullif(p_name,''))
    on conflict(number_id,customer) do update set name=coalesce(nullif(p_name,''),public.wa_chats.name) returning * into c;
  if c.lead_id is null and k is not null then
    select count(*),min(i.id) into n,lid from public.items i where i.kind='leads' and public.wa_key(i.data->>'phone')=k;
    if n=1 then update public.wa_chats set lead_id=lid where id=c.id; end if;   -- dois leads no mesmo telefone: a pessoa escolhe
  end if;
  insert into public.wa_messages(chat_id,wa_id,dir,src,type,body,status,sent_at)
    values(c.id,m->>'id',p_dir,p_src,t,coalesce(b,''),case when p_dir='out' then 'sent' end,at) on conflict(wa_id) do nothing;
  get diagnostics ins = row_count;
  if ins=0 then return false; end if;
  update public.wa_chats set
    last_text=case when last_at is null or at>=last_at then left(coalesce(nullif(b,''),'['||t||']'),120) else last_text end,
    last_at=greatest(last_at,at),
    last_in_at=case when p_dir='in' then greatest(last_in_at,at) else last_in_at end,
    unread=case when p_src='history' then unread when p_dir='in' then unread+1 else 0 end
  where id=c.id;
  return true;
end $$;

create or replace function public.wa_status(p_wa text, p_status text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update public.wa_messages set status=p_status,error=p_error where wa_id=p_wa and public.wa_rank(p_status)>public.wa_rank(status);
  if not exists(select 1 from public.wa_messages where wa_id=p_wa) then
    insert into public.wa_early_status(wa_id,status,error) values(p_wa,p_status,p_error)
      on conflict(wa_id) do update set status=excluded.status,error=excluded.error where public.wa_rank(excluded.status)>public.wa_rank(public.wa_early_status.status);
  end if;
end $$;

-- recebe o aviso do provedor inteiro, no formato da Cloud API
create or replace function public.wa_ingest(payload jsonb) returns int
language plpgsql security definer set search_path = '' as $$
declare ch jsonb; v jsonb; num public.wa_numbers; m jsonb; s jsonb; th jsonb; h jsonb; total int := 0; me text; nm text; cust text;
begin
  for ch in select x from jsonb_array_elements(coalesce(payload->'entry','[]')) e, jsonb_array_elements(coalesce(e->'changes','[]')) x loop
    v := ch->'value';
    select * into num from public.wa_numbers where id=v#>>'{metadata,phone_number_id}' and active;
    if not found then continue; end if;    -- número que não é do piloto
    me := regexp_replace(num.phone,'\D','','g');
    if ch->>'field'='messages' then
      for m in select * from jsonb_array_elements(coalesce(v->'messages','[]')) loop
        cust := coalesce(m->>'from',m->>'from_user_id');
        select c#>>'{profile,name}' into nm from jsonb_array_elements(coalesce(v->'contacts','[]')) c where cust in (c->>'wa_id',c->>'user_id') limit 1;
        if public.wa_store(num.id,cust,nm,m,'in','api') then total:=total+1; end if;
      end loop;
      for s in select * from jsonb_array_elements(coalesce(v->'statuses','[]')) loop
        if s->>'status' in ('sent','delivered','read','failed') then
          perform public.wa_status(s->>'id',s->>'status',coalesce(s#>>'{errors,0,error_data,details}',s#>>'{errors,0,title}')); total:=total+1; end if;
      end loop;
    elsif ch->>'field'='smb_message_echoes' then
      for m in select * from jsonb_array_elements(coalesce(v->'message_echoes','[]')) loop
        if public.wa_store(num.id,coalesce(m->>'to',m->>'to_user_id'),null,m,'out','phone') then total:=total+1; end if;
      end loop;
    elsif ch->>'field'='history' then
      for h in select * from jsonb_array_elements(coalesce(v->'history','[]')) loop
        for th in select * from jsonb_array_elements(coalesce(h->'threads','[]')) loop
          for m in select * from jsonb_array_elements(coalesce(th->'messages','[]')) loop
            if public.wa_store(num.id,th->>'id',null,m,case when regexp_replace(coalesce(m->>'from',''),'\D','','g')=me then 'out' else 'in' end,'history') then total:=total+1; end if;
          end loop;
        end loop;
      end loop;
    end if;
  end loop;
  return total;
end $$;

-- envio, passo 1 (com o login da pessoa): confere equipe e janela de 24 h e reserva a mensagem. go=false: já foi enviada antes.
create or replace function public.wa_send_begin(p_id uuid, p_chat uuid, p_text text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare c public.wa_chats; n int;
begin
  if not public.is_team() then raise exception 'sem_acesso'; end if;
  if length(trim(coalesce(p_text,'')))=0 or length(p_text)>4096 then raise exception 'texto_invalido'; end if;
  select ch.* into c from public.wa_chats ch join public.wa_numbers w on w.id=ch.number_id and w.active where ch.id=p_chat;
  if not found then raise exception 'conversa_nao_encontrada'; end if;
  if c.last_in_at is null or c.last_in_at < now()-interval '24 hours' then raise exception 'janela_fechada'; end if;
  insert into public.wa_messages(id,chat_id,dir,src,body,status,by_email) values(p_id,p_chat,'out','api',p_text,'sending',auth.jwt()->>'email')
    on conflict(id) do update set status='sending',error=null,sent_at=now()
      where public.wa_messages.chat_id=p_chat and public.wa_messages.body=p_text and public.wa_messages.status in ('failed','unknown') and public.wa_messages.wa_id is null;
  get diagnostics n = row_count;
  return jsonb_build_object('go',n=1,'to',c.customer,'number_id',c.number_id);
end $$;

-- envio, passo 2 (só o servidor): grava o resultado
create or replace function public.wa_send_done(p_id uuid, p_wa text, p_status text, p_error text) returns void
language plpgsql security definer set search_path = '' as $$
declare e public.wa_early_status;
begin
  update public.wa_messages set wa_id=p_wa,status=p_status,error=p_error where id=p_id and status='sending';
  if p_wa is null then return; end if;
  update public.wa_chats c set last_text=left(m.body,120),last_at=greatest(c.last_at,m.sent_at),unread=0 from public.wa_messages m where m.id=p_id and c.id=m.chat_id;
  delete from public.wa_early_status where wa_id=p_wa returning * into e;
  if found then perform public.wa_status(p_wa,e.status,e.error); end if;
end $$;

create or replace function public.wa_link_chat(p_chat uuid, p_lead text) returns void
language plpgsql security definer set search_path = '' as $$
begin if not public.is_team() then raise exception 'sem_acesso'; end if;
  update public.wa_chats set lead_id=nullif(p_lead,'') where id=p_chat; end $$;
create or replace function public.wa_mark_read(p_chat uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin if not public.is_team() then raise exception 'sem_acesso'; end if;
  update public.wa_chats set unread=0 where id=p_chat and unread>0; end $$;

revoke all on function public.wa_store(text,text,text,jsonb,text,text), public.wa_status(text,text,text), public.wa_ingest(jsonb),
  public.wa_send_begin(uuid,uuid,text), public.wa_send_done(uuid,text,text,text), public.wa_link_chat(uuid,text), public.wa_mark_read(uuid) from public, anon, authenticated;
grant execute on function public.wa_ingest(jsonb), public.wa_send_done(uuid,text,text,text) to service_role;
grant execute on function public.wa_send_begin(uuid,uuid,text), public.wa_link_chat(uuid,text), public.wa_mark_read(uuid) to authenticated;

do $$ begin
  begin alter publication supabase_realtime add table public.wa_chats; exception when duplicate_object then null; end;
  begin alter publication supabase_realtime add table public.wa_messages; exception when duplicate_object then null; end;
end $$;
