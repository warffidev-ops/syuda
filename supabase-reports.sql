-- «Сюда!»: жалобы и модерация. Запускать ПОСЛЕ supabase.sql и supabase-auth.sql.
-- Supabase → SQL Editor → New query → вставь целиком → Run. Повторный запуск безопасен.
--
-- Как работает: любой вошедший может пожаловаться на чужой тайник (один раз).
-- После 3 жалоб от разных людей тайник скрывается с карты, пока модератор не решит:
-- вернуть его или удалить. Модераторы видят все жалобы в приложении: Профиль → Модерация.

alter table public.drops add column if not exists hidden  boolean not null default false;
alter table public.drops add column if not exists reports int     not null default 0;

create table if not exists public.reports (
  id         bigserial primary key,
  drop_id    uuid not null references public.drops(id) on delete cascade,
  reporter   text not null,
  reason     text not null check (reason in ('spam','abuse','danger','personal','other')),
  note       text check (char_length(note) <= 300),
  created_at timestamptz not null default now(),
  unique (drop_id, reporter)
);
alter table public.reports enable row level security;
revoke all on public.reports from anon, authenticated;

create table if not exists public.admins (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.admins enable row level security;
revoke all on public.admins from anon, authenticated;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from admins where user_id = auth.uid())
$$;

-- Скрытые тайники видят только автор и модераторы
drop policy if exists "drops readable" on public.drops;
create policy "drops readable" on public.drops for select
  using (not hidden or owner = auth.uid() or is_admin());

-- Пожаловаться
create or replace function public.report_drop(p_id uuid, p_reason text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare k text := me_key(); d drops; n int; limit_n constant int := 3;
begin
  select * into d from drops where id = p_id;
  if not found then return jsonb_build_object('status', 'gone'); end if;
  if exists (select 1 from drop_secrets where drop_id = p_id and owner_hash = k) then
    return jsonb_build_object('status', 'own');
  end if;
  insert into reports (drop_id, reporter, reason, note)
  values (p_id, k, p_reason, nullif(left(trim(coalesce(p_note, '')), 300), ''))
  on conflict (drop_id, reporter) do nothing;
  if not found then return jsonb_build_object('status', 'already'); end if;
  select count(*) into n from reports where drop_id = p_id;
  update drops set reports = n, hidden = hidden or n >= limit_n where id = p_id;
  return jsonb_build_object('status', 'ok', 'hidden', n >= limit_n);
end $$;

-- Модерация: тайники с жалобами, вместе с содержимым
create or replace function public.mod_queue()
returns jsonb language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Только для модераторов' using errcode = '42501'; end if;
  return coalesce((
    select jsonb_agg(x order by x->>'hidden' desc, (x->>'reports')::int desc)
    from (
      select jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'title', d.title, 'author', d.author, 'question', d.question,
        'created_at', d.created_at, 'lat', d.lat, 'lng', d.lng, 'hidden', d.hidden, 'reports', d.reports,
        'body', s.body, 'photo', s.photo,
        'items', (select jsonb_agg(jsonb_build_object('reason', r.reason, 'note', r.note, 'at', r.created_at) order by r.created_at desc)
                  from reports r where r.drop_id = d.id)) as x
      from drops d join drop_secrets s on s.drop_id = d.id
      where d.reports > 0 or d.hidden
    ) q), '[]'::jsonb);
end $$;

-- Решение модератора: 'keep' — вернуть на карту и сбросить жалобы, 'delete' — удалить
create or replace function public.mod_resolve(p_id uuid, p_action text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Только для модераторов' using errcode = '42501'; end if;
  if p_action = 'delete' then
    delete from drops where id = p_id;
  elsif p_action = 'keep' then
    delete from reports where drop_id = p_id;
    update drops set hidden = false, reports = 0 where id = p_id;
  else
    raise exception 'unknown action';
  end if;
  return found;
end $$;

-- Открыть тайник (то же, что в supabase-auth.sql, плюс: скрытый по жалобам тайник открывают только автор и модераторы)
create or replace function public.open_drop(p_id uuid, p_lat float8, p_lng float8, p_answer text default null)
returns jsonb language plpgsql security definer set search_path = public, extensions as $$
declare d drops; s drop_secrets; dist float8; k text := me_key(); mine boolean; signed boolean;
begin
  select * into d from drops where id = p_id;
  if not found then return jsonb_build_object('status', 'gone'); end if;
  select * into s from drop_secrets where drop_id = p_id;
  mine := s.owner_hash = k;
  if d.hidden and not mine and not is_admin() then return jsonb_build_object('status', 'gone'); end if;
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

revoke execute on function public.report_drop(uuid, text, text), public.mod_queue(), public.mod_resolve(uuid, text)
  from public, anon;
grant execute on function public.report_drop(uuid, text, text), public.mod_queue(), public.mod_resolve(uuid, text)
  to authenticated;
grant execute on function public.is_admin() to anon, authenticated;

-- ============================================================================
-- Сделать себя модератором: впиши СВОЮ почту (ту, с которой входишь в приложение)
-- вместо you@example.com и запусти эти строки ещё раз отдельно, если нужно.
-- ============================================================================
insert into public.admins (user_id)
select id from auth.users where email = lower('you@example.com')
on conflict do nothing;
