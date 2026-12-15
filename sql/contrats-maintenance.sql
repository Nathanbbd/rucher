-- Quai 33 · saison 2 : contrats de maintenance de la flotte de l'alliance
-- À coller dans Supabase > SQL Editor, puis « Run ». Ne remet rien à zéro.

alter table alliance add column if not exists contrat text;
alter table alliance add column if not exists contrat_fin timestamptz;

-- Souscrit 24 h de contrat pour toute la flotte, payé par la caisse :
--   entretien : 150 € par camion · premium : 400 € par camion
-- Prolonge si c'est le même niveau, remplace sinon.
create or replace function alliance_contrat(j text, n text) returns numeric
language plpgsql security definer set search_path = public as $$
declare r numeric; c int; p numeric; cur text; fin timestamptz;
begin
  r := case n when 'entretien' then 150 when 'premium' then 400 end;
  if r is null then return null; end if;
  select count(*) into c from flotte;
  p := r * greatest(c, 1);
  select contrat, contrat_fin into cur, fin from alliance where id = 1 for update;
  update alliance set caisse = caisse - p,
    contrat = n,
    contrat_fin = case when cur = n and fin > now() then fin else now() end + interval '24 hours'
   where id = 1 and caisse >= p;
  if not found then return null; end if;
  return p;
end $$;
grant execute on function alliance_contrat(text, text) to anon, authenticated;
