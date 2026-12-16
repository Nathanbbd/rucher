-- Rails 33 · tables du jeu (n'affecte pas Quai 33). À coller dans Supabase > SQL Editor, puis « Run ».
create table if not exists rails_joueurs (id text primary key, region text, maj timestamptz, argent numeric, ca numeric, lignes int, taux numeric);
create table if not exists rails_voies (id text primary key, niveau int not null default 0, cible int not null default 0, fin timestamptz, par text);
create table if not exists rails_lignes (id bigserial primary key, joueur text, de text, vers text, bien text, loco text, chemin jsonb, cree timestamptz not null default now());
create table if not exists rails_peages (id bigserial primary key, de text, vers text, montant numeric, quand timestamptz not null default now(), encaisse boolean not null default false);
create table if not exists rails_fil (id bigserial primary key, joueur text, message text, quand timestamptz not null default now());
do $$ declare t text; begin
  foreach t in array array['rails_joueurs','rails_voies','rails_lignes','rails_peages','rails_fil'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists jeu on %I', t);
    execute format('create policy jeu on %I for all to anon, authenticated using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on %I to anon, authenticated', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to anon, authenticated;

-- v9 : position des trains de chacun (horloge de l'aller-retour)
alter table rails_lignes add column if not exists trajet numeric, add column if not exists t0 timestamptz;

-- v10 : réserve commune (charbon, carburant, bois), caisse commune, gare de Paris, grands contrats
create table if not exists rails_reserve (id text primary key, qte numeric not null default 0);
insert into rails_reserve (id, qte) values ('charbon',500),('carburant',500),('bois',300),('caisse',0),('gare',0) on conflict (id) do nothing;
alter table rails_reserve enable row level security;
drop policy if exists jeu on rails_reserve;
create policy jeu on rails_reserve for select to anon, authenticated using (true);
grant select on rails_reserve to anon, authenticated;
-- ajoute d (positif) ou retire au plus -d (négatif) ; renvoie ce qui a vraiment été ajouté ou retiré
create or replace function rails_res(r text, d numeric) returns numeric language plpgsql security definer set search_path = public as $$
declare q numeric; t numeric;
begin
  insert into rails_reserve (id, qte) values (r, 0) on conflict (id) do nothing;
  select qte into q from rails_reserve where id = r for update;
  if d >= 0 then update rails_reserve set qte = q + d where id = r; return d; end if;
  t := least(q, -d); update rails_reserve set qte = q - t where id = r; return -t;
end $$;
revoke all on function rails_res(text, numeric) from public;
grant execute on function rails_res(text, numeric) to anon, authenticated;
