-- Quai 33 · saison 2 : usure, revente et marché de l'occasion des camions de l'alliance
-- À coller dans Supabase > SQL Editor, puis « Run ». Ne remet rien à zéro.

alter table flotte add column if not exists usure numeric not null default 0;

create table if not exists occasions (slot text primary key, par text, quand timestamptz not null default now());
alter table occasions enable row level security;
drop policy if exists occasions_lecture on occasions;
create policy occasions_lecture on occasions for select using (true);
grant select on occasions to anon, authenticated;

create or replace function prix_neuf(t text) returns numeric language sql immutable as $$
  select case t when 'porteur' then 6000 when 'semi' then 10000 when 'mega' then 16000 end::numeric
$$;

-- Usure : + d % par trajet (le jeu l'appelle quand un camion part)
create or replace function alliance_user(f bigint, d numeric) returns numeric
language plpgsql security definer set search_path = public as $$
declare u numeric;
begin
  if d is null or d < 0 or d > 5 then return null; end if;
  update flotte set usure = least(100, usure + d) where id = f returning usure into u;
  return u;
end $$;

-- Revente d'un camion libre au dépôt : 60 % du prix neuf × (1 - usure), versé dans la caisse. Il reste toujours au moins 3 camions.
create or replace function alliance_vendre(j text, f bigint) returns numeric
language plpgsql security definer set search_path = public as $$
declare t text; u numeric; p numeric;
begin
  if (select count(*) from flotte) <= 3 then return null; end if;
  select type, usure into t, u from flotte
   where id = f and resa is null and libre_a <= now() for update;
  if t is null then return null; end if;
  p := round(prix_neuf(t) * 0.6 * (1 - u / 100));
  delete from flotte where id = f;
  update alliance set caisse = caisse + p where id = 1;
  return p;
end $$;

-- Les 3 offres d'occasion de l'heure en cours (les mêmes pour tout le monde)
create or replace function occasion_offre(slot text) returns json language sql stable as $$
  select json_build_object(
    'slot', slot,
    'type', (array['porteur','semi','mega'])[1 + (('x' || substr(md5(slot), 1, 6))::bit(24)::int % 3)],
    'usure', 20 + (('x' || substr(md5(slot), 7, 6))::bit(24)::int % 51))
$$;

create or replace function alliance_occasions() returns json
language plpgsql stable security definer set search_path = public as $$
declare h text := to_char(now() at time zone 'UTC', 'YYYYMMDDHH24'); r jsonb := '[]'::jsonb; o json; i int;
begin
  for i in 0..2 loop
    o := occasion_offre(h || '-' || i);
    r := r || jsonb_build_array(jsonb_build_object(
      'slot', o->>'slot', 'type', o->>'type', 'usure', (o->>'usure')::numeric,
      'prix', round(prix_neuf(o->>'type') * (1 - (o->>'usure')::numeric / 100) * 0.9),
      'pris', exists(select 1 from occasions where occasions.slot = o->>'slot'),
      'fin', date_trunc('hour', now()) + interval '1 hour'));
  end loop;
  return r::json;
end $$;

-- Achat d'une offre de l'heure en cours avec la caisse (le premier qui achète l'emporte)
create or replace function alliance_occasion(j text, s text) returns bigint
language plpgsql security definer set search_path = public as $$
declare h text := to_char(now() at time zone 'UTC', 'YYYYMMDDHH24'); o json; p numeric; nid bigint;
begin
  if s not in (h || '-0', h || '-1', h || '-2') then return null; end if;
  o := occasion_offre(s);
  p := round(prix_neuf(o->>'type') * (1 - (o->>'usure')::numeric / 100) * 0.9);
  insert into occasions(slot, par) values (s, j) on conflict do nothing;
  if not found then return null; end if;
  update alliance set caisse = caisse - p where id = 1 and caisse >= p;
  if not found then delete from occasions where slot = s; return null; end if;
  insert into flotte(type, usure, libre_a, acheteur, etat, lieu)
    values (o->>'type', (o->>'usure')::numeric, now(), j, 'libre', 'depot') returning id into nid;
  return nid;
end $$;

grant execute on function alliance_user(bigint, numeric) to anon, authenticated;
grant execute on function alliance_vendre(text, bigint) to anon, authenticated;
grant execute on function alliance_occasions() to anon, authenticated;
grant execute on function alliance_occasion(text, text) to anon, authenticated;
