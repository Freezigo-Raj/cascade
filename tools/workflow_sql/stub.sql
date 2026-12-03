do $$ begin create role authenticated nologin; exception when others then null; end $$;
do $$ begin create role anon nologin; exception when others then null; end $$;
create schema auth;
create table auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
create or replace function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
grant usage on schema auth to authenticated;
grant execute on all functions in schema auth to authenticated;
insert into auth.users values
 ('11111111-1111-7111-8111-111111111111','vishal@x.in'),
 ('22222222-2222-7222-8222-222222222222','raj@x.in'),
 ('33333333-3333-7333-8333-333333333333','hazrat@x.in'),
 ('44444444-4444-7444-8444-444444444444','samrat@x.in');
create publication supabase_realtime;
