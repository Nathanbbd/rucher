-- Quai 33 · saison 2 : révision d'un camion même en route (il passe 30 s à l'atelier en rentrant au dépôt)
create or replace function alliance_reviser2(j text, f bigint) returns numeric
language plpgsql security definer set search_path = public as $$
declare t text; u numeric; p numeric;
begin
  select type, usure into t, u from flotte where id = f and resa is null for update;
  if t is null or u < 1 then return null; end if;
  p := round(prix_neuf(t) * 0.30 * u / 100);
  update alliance set caisse = caisse - p where id = 1 and caisse >= p;
  if not found then return null; end if;
  update flotte set usure = 0, libre_a = greatest(libre_a, now()) + interval '30 seconds' where id = f;
  return p;
end $$;
grant execute on function alliance_reviser2(text, bigint) to anon, authenticated;
