-- «Сюда!»: схема базы для Supabase.
-- Вставь целиком в Supabase → SQL Editor → New query → Run. Повторный запуск безопасен.

create extension if not exists pgcrypto with schema extensions;

-- Публичная часть тайника: видно всем на карте
create table if not exists public.drops (
  id         uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  lat        double precision not null check (lat between -90 and 90),
  lng        double precision not null check (lng between -180 and 180),
  kind       text not null check (kind in ('note','gift','egg','photo','riddle','capsule')),
  title      text not null check (char_length(title) between 1 and 80),
  author     text not null default 'аноним' check (char_length(author) <= 40),
  radius     int  not null default 50 check (radius between 20 and 1000),
  open_at    timestamptz,
  max_finds  int check (max_finds is null or max_finds between 1 and 1000),
  finds      int not null default 0,
  question   text check (char_length(question) <= 200),
  on_spot    boolean not null default true
);
create index if not exists drops_lat_lng on public.drops (lat, lng);

-- Секретная часть: отдаётся только через open_drop(), когда ты рядом
create table if not exists public.drop_secrets (
  drop_id    uuid primary key references public.drops(id) on delete cascade,
  body       text check (char_length(body) <= 2000),
  photo      text,
  answer     text,
  owner_hash text not null
);

-- Кто нашёл (журнал находок)
create table if not exists public.finds (
  id         bigserial primary key,
  drop_id    uuid not null references public.drops(id) on delete cascade,
  finder     text not null,
  device     text not null,
  note       text check (char_length(note) <= 300),
  created_at timestamptz not null default now(),
  unique (drop_id, device)
);

alter table public.drops        enable row level security;
alter table public.drop_secrets enable row level security;
alter table public.finds        enable row level security;

drop policy if exists "drops readable" on public.drops;
create policy "drops readable" on public.drops for select using (true);

revoke all on public.drop_secrets, public.finds from anon, authenticated;
revoke insert, update, delete on public.drops from anon, authenticated;
grant select on public.drops to anon, authenticated;

-- Расстояние в метрах
create or replace function public.dist_m(a1 float8, o1 float8, a2 float8, o2 float8)
returns float8 language sql immutable as $$
  select 2 * 6371000 * asin(sqrt(
    power(sin(radians(a2 - a1) / 2), 2) +
    cos(radians(a1)) * cos(radians(a2)) * power(sin(radians(o2 - o1) / 2), 2)))
$$;

create or replace function public.norm_answer(t text)
returns text language sql immutable as $$
  select nullif(replace(lower(trim(coalesce(t, ''))), 'ё', 'е'), '')
$$;

-- Создать тайник
create or replace function public.create_drop(p jsonb)
returns uuid language plpgsql security definer set search_path = public, extensions as $$
declare nid uuid;
begin
  if coalesce(p->>'token', '') = '' then raise exception 'no token'; end if;
  if p->>'kind' = 'riddle' and norm_answer(p->>'answer') is null then raise exception 'riddle needs answer'; end if;
  insert into drops (lat, lng, kind, title, author, radius, open_at, max_finds, question, on_spot)
  values ((p->>'lat')::float8, (p->>'lng')::float8, p->>'kind', trim(p->>'title'),
          left(coalesce(nullif(trim(p->>'author'), ''), 'аноним'), 40),
          coalesce((p->>'radius')::int, 50), nullif(p->>'open_at', '')::timestamptz,
          nullif(p->>'max_finds', '')::int, nullif(trim(p->>'question'), ''),
          coalesce((p->>'on_spot')::boolean, true))
  returning id into nid;
  insert into drop_secrets (drop_id, body, photo, answer, owner_hash)
  values (nid, left(p->>'body', 2000), nullif(p->>'photo', ''), norm_answer(p->>'answer'),
          encode(digest(p->>'token', 'sha256'), 'hex'));
  return nid;
end $$;

-- Открыть тайник: проверка расстояния, даты, ответа на загадку и лимита подарков
create or replace function public.open_drop(p_id uuid, p_lat float8, p_lng float8, p_token text,
                                            p_finder text default 'аноним', p_answer text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare d drops; s drop_secrets; dist float8; dev text; mine boolean;
begin
  select * into d from drops where id = p_id;
  if not found then return jsonb_build_object('status', 'gone'); end if;
  select * into s from drop_secrets where drop_id = p_id;
  dev  := encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
  mine := s.owner_hash = dev;
  -- уже найденный тобой тайник открывается откуда угодно
  if not mine and not exists (select 1 from finds where drop_id = p_id and device = dev) then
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
    insert into finds (drop_id, finder, device)
    values (p_id, left(coalesce(nullif(trim(p_finder), ''), 'аноним'), 40), dev);
  end if;
  return jsonb_build_object('status', 'ok', 'mine', mine, 'body', s.body, 'photo', s.photo,
    'log', coalesce((select jsonb_agg(jsonb_build_object('who', f.finder, 'note', f.note, 'at', f.created_at)
                                      order by f.created_at desc)
                     from (select * from finds where drop_id = p_id order by created_at desc limit 50) f), '[]'::jsonb));
end $$;

-- Запись в журнал находки
create or replace function public.sign_drop(p_id uuid, p_token text, p_note text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
begin
  update finds set note = left(trim(p_note), 300)
  where drop_id = p_id and device = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex');
  return found;
end $$;

-- Удалить свой тайник
create or replace function public.delete_drop(p_id uuid, p_token text)
returns boolean language plpgsql security definer set search_path = public, extensions as $$
begin
  delete from drops where id = p_id and exists (
    select 1 from drop_secrets where drop_id = p_id
      and owner_hash = encode(digest(coalesce(p_token, ''), 'sha256'), 'hex'));
  return found;
end $$;

revoke execute on function public.create_drop(jsonb), public.open_drop(uuid, float8, float8, text, text, text),
  public.sign_drop(uuid, text, text), public.delete_drop(uuid, text) from public;
grant execute on function public.create_drop(jsonb), public.open_drop(uuid, float8, float8, text, text, text),
  public.sign_drop(uuid, text, text), public.delete_drop(uuid, text) to anon, authenticated;

-- Хранилище фото
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('photos', 'photos', true, 3145728, array['image/jpeg'])
on conflict (id) do nothing;

drop policy if exists "tainik upload" on storage.objects;
create policy "tainik upload" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'photos');
