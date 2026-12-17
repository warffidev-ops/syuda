-- «Сюда!»: аккаунты по email. Запускать ПОСЛЕ supabase.sql.
-- Supabase → SQL Editor → New query → вставь целиком → Run. Повторный запуск безопасен.
-- После этого создавать и открывать тайники могут только вошедшие пользователи;
-- смотреть карту можно без входа.

-- Профиль: ник пользователя
create table if not exists public.profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  name       text not null check (char_length(trim(name)) between 1 and 40),
  created_at timestamptz not null default now()
);
alter table public.profiles enable row level security;
drop policy if exists "profiles readable" on public.profiles;
create policy "profiles readable" on public.profiles for select using (true);
drop policy if exists "profiles own insert" on public.profiles;
create policy "profiles own insert" on public.profiles for insert to authenticated with check (id = auth.uid());
drop policy if exists "profiles own update" on public.profiles;
create policy "profiles own update" on public.profiles for update to authenticated using (id = auth.uid()) with check (id = auth.uid());
grant select on public.profiles to anon, authenticated;
grant insert, update on public.profiles to authenticated;

-- Автор тайника (для списка «Мои» на любом устройстве)
alter table public.drops add column if not exists owner uuid references auth.users(id) on delete set null;
create index if not exists drops_owner on public.drops (owner);

-- Старые функции без входа больше не нужны
drop function if exists public.create_drop(jsonb);
drop function if exists public.open_drop(uuid, float8, float8, text, text, text);
drop function if exists public.sign_drop(uuid, text, text);
drop function if exists public.delete_drop(uuid, text);

-- Кто я: 'user:<uuid>' или ошибка, если не вошёл
create or replace function public.me_key()
returns text language plpgsql stable as $$
begin
  if auth.uid() is null then raise exception 'Войди в аккаунт' using errcode = '28000'; end if;
  return 'user:' || auth.uid();
end $$;

create or replace function public.my_name()
returns text language sql stable security definer set search_path = public as $$
  select coalesce((select name from profiles where id = auth.uid()), 'аноним')
$$;

-- Создать тайник
create or replace function public.create_drop(p jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare nid uuid; k text := me_key();
begin
  if p->>'kind' = 'riddle' and norm_answer(p->>'answer') is null then raise exception 'riddle needs answer'; end if;
  insert into drops (lat, lng, kind, title, author, radius, open_at, max_finds, question, on_spot, owner)
  values ((p->>'lat')::float8, (p->>'lng')::float8, p->>'kind', trim(p->>'title'), left(my_name(), 40),
          coalesce((p->>'radius')::int, 50), nullif(p->>'open_at', '')::timestamptz,
          nullif(p->>'max_finds', '')::int, nullif(trim(p->>'question'), ''),
          coalesce((p->>'on_spot')::boolean, true), auth.uid())
  returning id into nid;
  insert into drop_secrets (drop_id, body, photo, answer, owner_hash)
  values (nid, left(p->>'body', 2000), nullif(p->>'photo', ''), norm_answer(p->>'answer'), k);
  return nid;
end $$;

-- Открыть тайник
create or replace function public.open_drop(p_id uuid, p_lat float8, p_lng float8, p_answer text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare d drops; s drop_secrets; dist float8; k text := me_key(); mine boolean; signed boolean;
begin
  select * into d from drops where id = p_id;
  if not found then return jsonb_build_object('status', 'gone'); end if;
  select * into s from drop_secrets where drop_id = p_id;
  mine := s.owner_hash = k;
  if not mine and not exists (select 1 from finds where drop_id = p_id and device = k) then
    if d.open_at is not null and d.open_at > now() then
      return jsonb_build_object('status', 'time', 'open_at', d.open_at);
    end if;
    if p_lat is null or p_lng is null then return jsonb_build_object('status', 'far'); end if;
    dist := dist_m(d.lat, d.lng, p_lat, p_lng);
    if dist > d.radius then return jsonb_build_object('status', 'far', 'dist', round(dist)); end if;
    if s.answer is not null and norm_answer(p_answer) is distinct from s.answer then
      return jsonb_build_object('status', case when p_answer is null then 'ask' else 'wrong' end);
    end if;
    update drops set finds = finds + 1 where id = p_id and (max_finds is null or finds < max_finds);
    if not found then return jsonb_build_object('status', 'empty'); end if;
    insert into finds (drop_id, finder, device) values (p_id, left(my_name(), 40), k);
  end if;
  select note is not null into signed from finds where drop_id = p_id and device = k;
  return jsonb_build_object('status', 'ok', 'mine', mine, 'signed', coalesce(signed, false),
    'body', s.body, 'photo', s.photo,
    'log', coalesce((select jsonb_agg(jsonb_build_object('who', f.finder, 'note', f.note, 'at', f.created_at)
                                      order by f.created_at desc)
                     from (select * from finds where drop_id = p_id order by created_at desc limit 50) f), '[]'::jsonb));
end $$;

-- Запись в журнал
create or replace function public.sign_drop(p_id uuid, p_note text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update finds set note = left(trim(p_note), 300) where drop_id = p_id and device = me_key();
  return found;
end $$;

-- Удалить свой тайник
create or replace function public.delete_drop(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  delete from drops where id = p_id
    and exists (select 1 from drop_secrets where drop_id = p_id and owner_hash = me_key());
  return found;
end $$;

-- Что я нашёл (id тайников)
create or replace function public.my_finds()
returns setof uuid language sql stable security definer set search_path = public as $$
  select drop_id from finds where device = me_key()
$$;

-- Перенести в аккаунт тайники и находки, сделанные с этого телефона до входа
create or replace function public.claim_device(p_token text)
returns int language plpgsql security definer set search_path = public, extensions as $$
declare k text := me_key(); h text := encode(digest(coalesce(p_token, ''), 'sha256'), 'hex'); n int;
begin
  update drops set owner = auth.uid(), author = left(my_name(), 40)
    where id in (select drop_id from drop_secrets where owner_hash = h);
  update drop_secrets set owner_hash = k where owner_hash = h;
  get diagnostics n = row_count;
  update finds f set device = k where device = h
    and not exists (select 1 from finds g where g.drop_id = f.drop_id and g.device = k);
  return n;
end $$;

revoke execute on function public.me_key(), public.my_name(), public.create_drop(jsonb),
  public.open_drop(uuid, float8, float8, text), public.sign_drop(uuid, text), public.delete_drop(uuid),
  public.my_finds(), public.claim_device(text) from public, anon;
grant execute on function public.me_key(), public.my_name(), public.create_drop(jsonb),
  public.open_drop(uuid, float8, float8, text), public.sign_drop(uuid, text), public.delete_drop(uuid),
  public.my_finds(), public.claim_device(text) to authenticated;

-- Фото загружают только вошедшие
drop policy if exists "tainik upload" on storage.objects;
create policy "tainik upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'photos');
