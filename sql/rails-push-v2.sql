-- Rails 33 · notifications au choix
alter table rails_joueurs add column if not exists notifs jsonb, add column if not exists alertes jsonb;
grant select on rails_joueurs, rails_fil, rails_reserve to service_role;
