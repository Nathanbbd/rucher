-- Rails 33 · notifications sur le téléphone
-- 1) tables
create table if not exists rails_push (endpoint text primary key, joueur text not null, sub jsonb not null, maj timestamptz not null default now());
alter table rails_push enable row level security;
drop policy if exists jeu on rails_push;
create policy jeu on rails_push for all to anon, authenticated using (true) with check (true);
grant select, insert, update, delete on rails_push to anon, authenticated;
-- clés et journal d'envoi : réservés à la fonction (aucun accès depuis le jeu)
create table if not exists rails_push_cle (id int primary key, pub text not null, priv text not null);
alter table rails_push_cle enable row level security;
create table if not exists rails_push_envoye (id text primary key, quand timestamptz not null default now());
alter table rails_push_envoye enable row level security;
-- 2) lancer la fonction rails-push chaque minute
create extension if not exists pg_cron;
create extension if not exists pg_net;
select cron.unschedule('rails-push') where exists (select 1 from cron.job where jobname = 'rails-push');
select cron.schedule('rails-push', '* * * * *', $$
  select net.http_post(url := 'https://dhuopjtngjwrizuqijar.supabase.co/functions/v1/rails-push',
                       headers := '{"Content-Type":"application/json"}'::jsonb, body := '{}'::jsonb);
$$);
-- 3) ménage : on oublie les envois de plus de 2 jours
select cron.unschedule('rails-push-menage') where exists (select 1 from cron.job where jobname = 'rails-push-menage');
select cron.schedule('rails-push-menage', '17 4 * * *', $$ delete from rails_push_envoye where quand < now() - interval '2 days'; $$);
