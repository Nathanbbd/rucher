-- Quai 33 · saison 2 : pannes et révisions des camions de l'alliance
-- À coller dans Supabase > SQL Editor, puis « Run ». Ne remet rien à zéro.

-- Panne en route : le dépannage coûte 10 % du prix neuf à la caisse (la caisse ne descend pas sous 0)
create or replace function alliance_panne(f bigint) returns numeric
language plpgsql security definer set search_path = public as $$
declare t text; p numeric;
begin
  select type into t from flotte where id = f;
  if t is null then return null; end if;
  p := round(prix_neuf(t) * 0.10);
  update alliance set caisse = greatest(0, caisse - p) where id = 1;
  return p;
end $$;

-- Révision d'un camion libre au dépôt : 30 % du prix neuf × usure, remet l'usure à 0
create or replace function alliance_reviser(j text, f bigint) returns numeric
language plpgsql security definer set search_path = public as $$
declare t text; u numeric; p numeric;
begin
  select type, usure into t, u from flotte where id = f and resa is null and libre_a <= now() for update;
  if t is null or u < 1 then return null; end if;
  p := round(prix_neuf(t) * 0.30 * u / 100);
  update alliance set caisse = caisse - p where id = 1 and caisse >= p;
  if not found then return null; end if;
  update flotte set usure = 0 where id = f;
  return p;
end $$;

grant execute on function alliance_panne(bigint) to anon, authenticated;
grant execute on function alliance_reviser(text, bigint) to anon, authenticated;
