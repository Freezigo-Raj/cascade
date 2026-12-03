\set ON_ERROR_STOP 1
\set V '11111111-1111-7111-8111-111111111111'
\set R '22222222-2222-7222-8222-222222222222'
\set H '33333333-3333-7333-8333-333333333333'
\set S '44444444-4444-7444-8444-444444444444'
create or replace function pg_temp.who(u text, e text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', u, false), set_config('request.jwt.claims', json_build_object('sub',u,'email',e)::text, false); $$;
create or replace function pg_temp.states(p uuid) returns text language sql as $$
  select string_agg(key||'='||state||coalesce(':'||nullif(answer,''),'')||'#'||round, ' ' order by pos) from cascade_step where run_id = p $$;
create or replace function pg_temp.expect_fail(q text, why text) returns text language plpgsql as $$
begin execute q; raise exception 'EXPECTED FAILURE DID NOT HAPPEN: %', why;
exception when others then
  if sqlerrm like 'EXPECTED FAILURE%' then raise; end if;
  return 'ok refused ('||why||'): '||sqlerrm; end $$;
grant execute on all functions in schema pg_temp to authenticated;

set role authenticated;
select pg_temp.who(:'V','vishal@x.in');
insert into cascade_run (id, owner, owner_email, title, task_id, tz, created_at, created_at_offset, updated_at, updated_at_offset)
values ('aaaaaaaa-0000-7000-8000-000000000001', :'V', 'Vishal@X.in', 'Prompt order 42', 'bbbbbbbb-0000-7000-8000-000000000001', '+05:30', now(), '+05:30', now(), '+05:30');
insert into cascade_step (id, run_id, key, pos, title, doer_email, need, waits, question, answers, loop_answer, loop_limit, due_base, due_min, updated_at, updated_at_offset) values
 ('cccccccc-0000-7000-8000-000000000001','aaaaaaaa-0000-7000-8000-000000000001','s1',1,'Assemble','hazrat@x.in',0,'[]','', '[]','',0,'start',0, now(),'+05:30'),
 ('cccccccc-0000-7000-8000-000000000002','aaaaaaaa-0000-7000-8000-000000000001','s2',2,'QC','RAJ@x.in',1,'[{"step":"s1","on":"done"},{"step":"s3","on":"done","cycle":true}]','QC pass?','["Yes","No"]','No',2,'none',0, now(),'+05:30'),
 ('cccccccc-0000-7000-8000-000000000003','aaaaaaaa-0000-7000-8000-000000000001','s3',3,'Rework','hazrat@x.in',0,'[{"step":"s2","on":"done","answer":"No","cycle":true}]','','[]','',0,'open',1440, now(),'+05:30'),
 ('cccccccc-0000-7000-8000-000000000004','aaaaaaaa-0000-7000-8000-000000000001','s4',4,'Dispatch','',0,'[{"step":"s2","on":"done","answer":"Yes"}]','','[]','',0,'none',0, now(),'+05:30'),
 ('cccccccc-0000-7000-8000-000000000005','aaaaaaaa-0000-7000-8000-000000000001','s5',5,'Raj reviews','raj@x.in',0,'[{"step":"s2","on":"exhausted"}]','','[]','',0,'none',0, now(),'+05:30'),
 ('cccccccc-0000-7000-8000-000000000006','aaaaaaaa-0000-7000-8000-000000000001','s6',6,'Chase Hazrat','vishal@x.in',0,'[{"step":"s1","on":"overdue"}]','','[]','',0,'none',0, now(),'+05:30');
select 'before start: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select pg_temp.expect_fail($$update cascade_step set state='open' where key='s1'$$, 'owner writes engine column');
select pg_temp.expect_fail($$update cascade_run set state='running' where true$$, 'owner starts by update');
select cascade_run_start('aaaaaaaa-0000-7000-8000-000000000001', '+05:30');
select 'started: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select 'due s1 = started_at? '||(select s.due_at = r.started_at from cascade_step s join cascade_run r on r.id=s.run_id where key='s1');
reset role;
-- move the clock: pretend s1 is past due
select set_config('cascade.engine','on',false);
update cascade_step set due_at = now() - interval '1 hour' where key='s1';
select set_config('cascade.engine','',false);
set role authenticated;
select 'tick moved '||cascade_flow_tick();
select 'after overdue: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select 'tick again moved '||cascade_flow_tick()||' (same round, must be 0)';

-- Raj sees only his own steps
select pg_temp.who(:'R','raj@x.in');
select 'raj sees runs: '||(select count(*) from cascade_run)||' steps: '||(select string_agg(key,',' order by key) from cascade_step)||' title on step: '||(select max(run_title) from cascade_step);
select pg_temp.expect_fail($$select cascade_step_done('cccccccc-0000-7000-8000-000000000001','','+05:30')$$, 'raj finishes hazrat step');
with u as (update cascade_step set title='x' returning 1) select 'raj update rows hit: '||count(*) from u;

select pg_temp.who(:'H','hazrat@x.in');
select cascade_step_done('cccccccc-0000-7000-8000-000000000001','ignored','+05:30');
select 'assembled: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');

select pg_temp.who(:'R','raj@x.in');
select pg_temp.expect_fail($$select cascade_step_done('cccccccc-0000-7000-8000-000000000002','','+05:30')$$, 'no answer');
select pg_temp.expect_fail($$select cascade_step_done('cccccccc-0000-7000-8000-000000000002','Maybe','+05:30')$$, 'answer not offered');
select cascade_step_done('cccccccc-0000-7000-8000-000000000002','No','+05:30');
select 'QC no #1: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select pg_temp.who(:'H','hazrat@x.in');
select cascade_step_done('cccccccc-0000-7000-8000-000000000003','','+05:30');
select 'rework 1: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select pg_temp.who(:'R','raj@x.in');
select cascade_step_done('cccccccc-0000-7000-8000-000000000002','No','+05:30');
select 'QC no #2: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select pg_temp.who(:'H','hazrat@x.in');
select cascade_step_done('cccccccc-0000-7000-8000-000000000003','','+05:30');
select pg_temp.who(:'R','raj@x.in');
select cascade_step_done('cccccccc-0000-7000-8000-000000000002','No','+05:30');
select 'QC no #3 (exhausted): '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001');
select pg_temp.who(:'V','vishal@x.in');
select 'run before review: '||state from cascade_run;
select pg_temp.expect_fail($$select cascade_step_done('cccccccc-0000-7000-8000-000000000006','','+05:30') where false union all select cascade_step_done('cccccccc-0000-7000-8000-000000000005','','+05:30')$$, 'owner finishes raj step');
select cascade_step_done('cccccccc-0000-7000-8000-000000000006','','+05:30');
select pg_temp.who(:'R','raj@x.in');
select cascade_step_done('cccccccc-0000-7000-8000-000000000005','','+05:30');
select pg_temp.who(:'V','vishal@x.in');
select 'final: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000001')||' run='||(select state from cascade_run);
select pg_temp.expect_fail($$update cascade_step set title='late edit' where key='s1'$$, 'edit finished run');
