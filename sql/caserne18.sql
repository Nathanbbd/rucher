-- Caserne 18 · tables du jeu (n'affecte pas les autres jeux). À coller dans Supabase > SQL Editor, puis « Run ».
create table if not exists c18_joueurs (id text primary key, maj timestamptz, argent numeric, rep numeric, data jsonb);
create table if not exists c18_missions (id bigserial primary key, appel text not null, joueur text not null, engin text not null, ty text not null, cas text, t0 bigint, arr bigint, fin bigint, libre bigint, quand timestamptz not null default now());
create index if not exists c18_missions_quand on c18_missions (quand);
create table if not exists c18_fil (id bigserial primary key, joueur text, appel text, message text, quand timestamptz not null default now());
do $$ declare t text; begin
  foreach t in array array['c18_joueurs','c18_missions','c18_fil'] loop
    execute format('alter table %I enable row level security', t);
    execute format('drop policy if exists jeu on %I', t);
    execute format('create policy jeu on %I for all to anon, authenticated using (true) with check (true)', t);
    execute format('grant select, insert, update, delete on %I to anon, authenticated', t);
  end loop;
end $$;
grant usage, select on all sequences in schema public to anon, authenticated;
