-- Quai 33 · lancement de la saison 2
-- À coller dans Supabase > SQL Editor, puis « Run ». Remet l'alliance à zéro : ne s'annule pas.

-- 1. Nouvelles colonnes : type de camion et client d'une navette
alter table flotte add column if not exists type text not null default 'semi';
alter table transferts add column if not exists client int;

-- 2. Achat d'un camion par type (porteur 6 000 €, semi 10 000 €, méga 16 000 €)
create or replace function alliance_acheter2(j text, t text) returns bigint
language plpgsql security definer set search_path = public as $$
declare p numeric; nid bigint;
begin
  p := case t when 'porteur' then 6000 when 'semi' then 10000 when 'mega' then 16000 end;
  if p is null then return null; end if;
  update alliance set caisse = caisse - p where id = 1 and caisse >= p;
  if not found then return null; end if;
  insert into flotte(type, libre_a, acheteur) values (t, now(), j) returning id into nid;
  return nid;
end $$;
grant execute on function alliance_acheter2(text, text) to anon, authenticated;

-- 3. Remise à zéro de l'alliance
delete from transferts;
delete from fil;
delete from contributions;
delete from dons;
delete from attente;
delete from rush;
delete from offres;
delete from flotte;
insert into flotte(type, libre_a, etat, lieu) values
  ('porteur', now(), 'libre', 'depot'),
  ('semi',    now(), 'libre', 'depot'),
  ('mega',    now(), 'libre', 'depot');
update alliance set caisse = 3000 where id = 1;
update joueurs set ca = 0, reputation = 0, service = 100, stock = 0, capacite = 0,
  sites = 1, trophees = 0, besoin = 0, diag = null, quai_al = 0;
