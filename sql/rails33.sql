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
