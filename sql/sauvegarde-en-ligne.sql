-- Quai 33 · saison 2 : sauvegarde en ligne avec code à 4 chiffres (jouer sur téléphone ou ordinateur)
-- À coller dans Supabase > SQL Editor, puis « Run ». Ne remet rien à zéro.

create extension if not exists pgcrypto with schema extensions;

create table if not exists sauvegardes (
  id text primary key,
  pin text,                    -- code chiffré (jamais lisible)
  data jsonb,
  maj timestamptz,
  appareil text,
  essais int not null default 0,
  bloque_jusqua timestamptz
);
-- la table n'est lisible par personne : tout passe par les fonctions ci-dessous
alter table sauvegardes enable row level security;
revoke all on sauvegardes from anon, authenticated;

-- Infos publiques : existe-t-il une sauvegarde, un code, et de quand date-t-elle
create or replace function save_info(j text) returns json
language sql stable security definer set search_path = public, extensions as $$
  select coalesce((select json_build_object('existe', data is not null, 'a_pin', pin is not null, 'maj', maj)
                   from sauvegardes where id = j),
                  json_build_object('existe', false, 'a_pin', false, 'maj', null))
$$;

-- Vérifie le code (5 erreurs = blocage 10 min). Renvoie 'ok', 'pin', 'bloque' ou 'aucun'
create or replace function save_verif(j text, p text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare r sauvegardes%rowtype;
begin
  select * into r from sauvegardes where id = j for update;
  if not found or r.pin is null then return 'aucun'; end if;
  if r.bloque_jusqua is not null and r.bloque_jusqua > now() then return 'bloque'; end if;
  if r.pin = crypt(p, r.pin) then
    update sauvegardes set essais = 0, bloque_jusqua = null where id = j;
    return 'ok';
  end if;
  update sauvegardes set
    bloque_jusqua = case when essais + 1 >= 5 then now() + interval '10 minutes' else null end,
    essais = case when essais + 1 >= 5 then 0 else essais + 1 end
   where id = j;
  return 'pin';
end $$;

-- Crée le code la première fois (refuse s'il existe déjà)
create or replace function save_pin(j text, p text, a text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if p !~ '^[0-9]{4}$' then return 'format'; end if;
  insert into sauvegardes(id, pin, appareil) values (j, crypt(p, gen_salt('bf')), a)
  on conflict (id) do update set pin = excluded.pin, appareil = excluded.appareil
   where sauvegardes.pin is null;
  if not found then return 'existe'; end if;
  return 'ok';
end $$;

-- Écrit la partie, seulement depuis l'appareil qui l'a ouverte en dernier. Renvoie 'ok', 'pin', 'bloque' ou 'pris'
create or replace function save_ecrire(j text, p text, a text, d jsonb) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare v text; cur text;
begin
  v := save_verif(j, p);
  if v <> 'ok' then return v; end if;
  select appareil into cur from sauvegardes where id = j;
  if cur is not null and cur <> a then return 'pris'; end if;
  update sauvegardes set data = d, maj = now(), appareil = a where id = j;
  return 'ok';
end $$;

-- Ouvre la partie sur cet appareil (les autres passent en pause) et renvoie la sauvegarde
create or replace function save_lire(j text, p text, a text) returns json
language plpgsql security definer set search_path = public, extensions as $$
declare v text; r sauvegardes%rowtype;
begin
  v := save_verif(j, p);
  if v <> 'ok' then return json_build_object('etat', v); end if;
  update sauvegardes set appareil = a where id = j returning * into r;
  return json_build_object('etat', 'ok', 'data', r.data, 'maj', r.maj);
end $$;

revoke execute on function save_verif(text, text) from public, anon, authenticated;
grant execute on function save_info(text) to anon, authenticated;
grant execute on function save_pin(text, text, text) to anon, authenticated;
grant execute on function save_ecrire(text, text, text, jsonb) to anon, authenticated;
grant execute on function save_lire(text, text, text) to anon, authenticated;
