-- Sincronização do Dashboard-Estudos entre dispositivos.
-- Execute no SQL Editor do projeto Supabase. Pode ser executado de novo
-- (também atualiza projetos criados com versões anteriores sem apagar dados).
--
-- Segurança:
-- * Clientes (anon/authenticated) só podem LER as próprias linhas (RLS).
-- * Nenhum INSERT/UPDATE/DELETE direto: toda gravação passa por
--   push_study_records, que valida auth.uid(), revisão e conflito.
-- * Histórico de versões substituídas, somente leitura para a dona.

-- ---------------------------------------------------------------- tabelas

create table if not exists public.study_records (
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  id text not null,
  record jsonb not null,
  updated_at timestamptz not null,
  server_updated_at timestamptz not null default now(),
  rev bigint not null default 1,
  primary key (user_id, id)
);

-- Projetos criados com versões anteriores deste script.
alter table public.study_records add column if not exists rev bigint not null default 1;
-- previous_record (versão anterior) é legado: mantido para não apagar dados,
-- migrado para o histórico abaixo e não é mais atualizado.
alter table public.study_records add column if not exists previous_record jsonb;

create index if not exists study_records_user_server_updated_idx
  on public.study_records (user_id, server_updated_at);

-- Toda versão substituída fica aqui (uma linha por substituição).
create table if not exists public.study_record_history (
  history_id bigint generated always as identity primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  record_id text not null,
  rev bigint not null,            -- revisão da versão substituída
  record jsonb not null,          -- conteúdo da versão substituída
  replaced_by_rev bigint not null,
  replaced_at timestamptz not null default now()
);

create index if not exists study_record_history_user_record_idx
  on public.study_record_history (user_id, record_id, rev desc);

-- Migração única de previous_record para o histórico (idempotente).
insert into public.study_record_history (user_id, record_id, rev, record, replaced_by_rev, replaced_at)
select t.user_id, t.id, greatest(t.rev - 1, 0), t.previous_record, t.rev, t.server_updated_at
from public.study_records t
where t.previous_record is not null
  and not exists (
    select 1 from public.study_record_history h
    where h.user_id = t.user_id and h.record_id = t.id and h.replaced_by_rev = t.rev
  );

-- ---------------------------------------------------------------- permissões

alter table public.study_records enable row level security;
alter table public.study_record_history enable row level security;

-- Remove políticas de escrita de versões anteriores deste script.
drop policy if exists "study_records_insert_own" on public.study_records;
drop policy if exists "study_records_update_own" on public.study_records;

drop policy if exists "study_records_select_own" on public.study_records;
create policy "study_records_select_own" on public.study_records
  for select to authenticated using ((select auth.uid()) = user_id);

drop policy if exists "study_record_history_select_own" on public.study_record_history;
create policy "study_record_history_select_own" on public.study_record_history
  for select to authenticated using ((select auth.uid()) = user_id);

-- O Supabase concede ALL em tabelas novas a anon/authenticated por padrão:
-- revoga tudo e devolve somente SELECT (filtrado por RLS).
revoke all on public.study_records from public, anon, authenticated;
revoke all on public.study_record_history from public, anon, authenticated;
grant select on public.study_records to authenticated;
grant select on public.study_record_history to authenticated;

-- A sequência da coluna de identidade do histórico também herda os privilégios
-- padrão do Supabase: sem esta revogação, um cliente poderia usar setval e
-- quebrar a gravação do histórico de todas as contas. Só a função a utiliza.
REVOKE ALL ON SEQUENCE public.study_record_history_history_id_seq FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------- gravação controlada

-- Envio em lote. O servidor é o árbitro único e devolve, para CADA registro
-- enviado, a versão canônica: [{id, accepted, rev, record}].
--   * baseRev = rev atual  -> edição sequencial, aceita.
--   * baseRev < rev atual  -> edição concorrente: vence o maior updatedAt;
--     empate -> maior md5 do conteúdo (determinístico).
--   * conteúdo idêntico    -> nada muda.
-- A linha é travada (FOR UPDATE): envios simultâneos são serializados.
-- SECURITY DEFINER: grava com os privilégios da dona da tabela, mas SEMPRE
-- com user_id = auth.uid(); o cliente não informa user_id.
drop function if exists public.push_study_records(jsonb);
create function public.push_study_records(items jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  item jsonb;
  rec jsonb;
  rid text;
  base bigint;
  ts timestamptz;
  cur public.study_records%rowtype;
  wins boolean;
  result jsonb := '[]'::jsonb;
begin
  if uid is null then
    raise exception 'not authenticated';
  end if;
  if jsonb_typeof(items) <> 'array' or jsonb_array_length(items) > 500 then
    raise exception 'invalid payload';
  end if;

  for item in select value from jsonb_array_elements(items) loop
    rec := item -> 'record';
    rid := rec ->> 'id';
    if jsonb_typeof(rec) <> 'object' or coalesce(rid, '') = '' or length(rid) > 200 then
      raise exception 'invalid record';
    end if;
    base := coalesce((item ->> 'baseRev')::bigint, 0);
    ts := (rec ->> 'updatedAt')::timestamptz;
    if ts is null then
      raise exception 'invalid record';
    end if;

    insert into public.study_records (user_id, id, record, updated_at, server_updated_at, rev)
    values (uid, rid, rec, ts, clock_timestamp(), 1)
    on conflict (user_id, id) do nothing;

    if found then
      result := result || jsonb_build_array(jsonb_build_object('id', rid, 'accepted', true, 'rev', 1, 'record', rec));
      continue;
    end if;

    select * into cur from public.study_records t where t.user_id = uid and t.id = rid for update;

    if cur.record = rec then
      wins := false;
    elsif base = cur.rev then
      wins := true;
    else
      wins := (ts, md5(rec::text)) > (cur.updated_at, md5(cur.record::text));
    end if;

    if wins then
      insert into public.study_record_history (user_id, record_id, rev, record, replaced_by_rev)
      values (uid, rid, cur.rev, cur.record, cur.rev + 1);
      update public.study_records t
        set record = rec, updated_at = ts, server_updated_at = clock_timestamp(), rev = cur.rev + 1
        where t.user_id = uid and t.id = rid;
      result := result || jsonb_build_array(jsonb_build_object('id', rid, 'accepted', true, 'rev', cur.rev + 1, 'record', rec));
    else
      result := result || jsonb_build_array(jsonb_build_object('id', rid, 'accepted', false, 'rev', cur.rev, 'record', cur.record));
    end if;
  end loop;

  return result;
end;
$$;

revoke execute on function public.push_study_records(jsonb) from public, anon, authenticated;
grant execute on function public.push_study_records(jsonb) to authenticated;

-- ---------------------------------------------------------------- recuperação (só SQL Editor)

-- Restaura uma versão do histórico como nova revisão (a atual também vai
-- para o histórico). Os aparelhos recebem na próxima sincronização.
-- Não pode ser chamada pelo app: execute apenas no SQL Editor.
drop function if exists public.admin_restore_study_record(bigint);
create function public.admin_restore_study_record(target_history_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  h public.study_record_history%rowtype;
  cur public.study_records%rowtype;
begin
  select * into h from public.study_record_history where history_id = target_history_id;
  if not found then
    raise exception 'history_id % não encontrado', target_history_id;
  end if;
  select * into cur from public.study_records t
    where t.user_id = h.user_id and t.id = h.record_id for update;
  if not found then
    raise exception 'registro % não existe mais', h.record_id;
  end if;
  insert into public.study_record_history (user_id, record_id, rev, record, replaced_by_rev)
  values (cur.user_id, cur.id, cur.rev, cur.record, cur.rev + 1);
  update public.study_records t
    set record = h.record,
        updated_at = (h.record ->> 'updatedAt')::timestamptz,
        server_updated_at = clock_timestamp(),
        rev = cur.rev + 1
    where t.user_id = cur.user_id and t.id = cur.id;
  return jsonb_build_object('id', cur.id, 'rev', cur.rev + 1, 'record', h.record);
end;
$$;

revoke execute on function public.admin_restore_study_record(bigint) from public, anon, authenticated;
