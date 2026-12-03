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

-- RUN 2: two quotes, OR with cancel-rest, then book transport; made for Samrat (waiting until he accepts)
select pg_temp.who(:'V','vishal@x.in');
insert into cascade_run (id, owner, owner_email, title, task_id, tz, created_at, created_at_offset, updated_at, updated_at_offset)
values ('aaaaaaaa-0000-7000-8000-000000000002', :'V', 'vishal@x.in', 'Ship order 43', 'bbbbbbbb-0000-7000-8000-000000000002', '+05:30', now(), '+05:30', now(), '+05:30');
insert into cascade_step (id, run_id, key, pos, title, doer_email, need, waits, cancel_rest, updated_at, updated_at_offset) values
 ('dddddddd-0000-7000-8000-000000000001','aaaaaaaa-0000-7000-8000-000000000002','qa',1,'Quote from A','raj@x.in',0,'[]',false, now(),'+05:30'),
 ('dddddddd-0000-7000-8000-000000000002','aaaaaaaa-0000-7000-8000-000000000002','qb',2,'Quote from B','hazrat@x.in',0,'[]',false, now(),'+05:30'),
 ('dddddddd-0000-7000-8000-000000000003','aaaaaaaa-0000-7000-8000-000000000002','book',3,'Book transport','',1,'[{"step":"qa"},{"step":"qb"}]',true, now(),'+05:30'),
 ('dddddddd-0000-7000-8000-000000000004','aaaaaaaa-0000-7000-8000-000000000002','tmp',4,'Remove me','',0,'[]',false, now(),'+05:30');
delete from cascade_step where key = 'tmp';
select 'deleted waiting step, left: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000002');
-- hand the run's task to samrat before starting
insert into cascade_offer (id, from_owner, from_email, to_email, task_id, payload, state, created_at, created_at_offset, updated_at, updated_at_offset)
values ('eeeeeeee-0000-7000-8000-000000000001', :'V', 'vishal@x.in', 'samrat@x.in', 'bbbbbbbb-0000-7000-8000-000000000002', '{"title":"Ship order 43"}', 'offered', now(), '+05:30', now(), '+05:30');
select pg_temp.who(:'S','samrat@x.in');
update cascade_offer set state='accepted', to_owner = :'S', accepted_task_id = 'bbbbbbbb-0000-7000-8000-0000000000ff', updated_at = now(), updated_at_offset = '+05:30' where id = 'eeeeeeee-0000-7000-8000-000000000001';
select 'samrat owns: '||(select title||' '||state||' task='||task_id from cascade_run)||' | '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000002');
select pg_temp.who(:'V','vishal@x.in');
select 'vishal now sees runs='||(select count(*) from cascade_run where id='aaaaaaaa-0000-7000-8000-000000000002')||' steps='||(select count(*) from cascade_step where run_id='aaaaaaaa-0000-7000-8000-000000000002');
select pg_temp.who(:'H','hazrat@x.in');
select cascade_step_done('dddddddd-0000-7000-8000-000000000002','','+05:30');
select pg_temp.who(:'S','samrat@x.in');
select 'B quoted, A cancelled: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000002');
select pg_temp.who(:'R','raj@x.in');
select pg_temp.expect_fail($$select cascade_step_done('dddddddd-0000-7000-8000-000000000001','','+05:30')$$, 'cancelled step finished');
select pg_temp.who(:'V','vishal@x.in');
select pg_temp.expect_fail($$select cascade_step_done('dddddddd-0000-7000-8000-000000000003','','+05:30')$$, 'old owner finishes owner-default step');
select pg_temp.who(:'S','samrat@x.in');
select cascade_step_done('dddddddd-0000-7000-8000-000000000003','','+05:30');
select 'final: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000002')||' run='||(select state from cascade_run where id='aaaaaaaa-0000-7000-8000-000000000002');

-- RUN 3: yes path, then close early
select pg_temp.who(:'V','vishal@x.in');
insert into cascade_run (id, owner, owner_email, title, task_id, tz, created_at, created_at_offset, updated_at, updated_at_offset)
values ('aaaaaaaa-0000-7000-8000-000000000003', :'V', 'vishal@x.in', 'Order 44', 'bbbbbbbb-0000-7000-8000-000000000003', '+05:30', now(), '+05:30', now(), '+05:30');
insert into cascade_step (id, run_id, key, pos, title, doer_email, waits, question, answers, loop_answer, loop_limit, delay_min, due_base, due_min, updated_at, updated_at_offset) values
 ('ffffffff-0000-7000-8000-000000000001','aaaaaaaa-0000-7000-8000-000000000003','qc',1,'QC','',  '[]','Pass?','["Yes","No"]','',0,0,'none',0, now(),'+05:30'),
 ('ffffffff-0000-7000-8000-000000000002','aaaaaaaa-0000-7000-8000-000000000003','go',2,'Dispatch','raj@x.in','[{"step":"qc","answer":"Yes"}]','','[]','',0,120,'open',60, now(),'+05:30'),
 ('ffffffff-0000-7000-8000-000000000003','aaaaaaaa-0000-7000-8000-000000000003','fix',3,'Fix','hazrat@x.in','[{"step":"qc","answer":"No"}]','','[]','',0,0,'none',0, now(),'+05:30'),
 ('ffffffff-0000-7000-8000-000000000004','aaaaaaaa-0000-7000-8000-000000000003','inv',4,'Invoice','',  '[{"step":"go"},{"step":"fix"}]','','[]','',0,0,'none',0, now(),'+05:30');
select pg_temp.expect_fail($$insert into cascade_step (id, run_id, key, pos, title, loop_answer, updated_at, updated_at_offset) values ('ffffffff-0000-7000-8000-0000000000aa','aaaaaaaa-0000-7000-8000-000000000003','bad',9,'Bad','No',now(),'+05:30')$$, 'loop with no question');
select pg_temp.expect_fail($$select cascade_run_start('aaaaaaaa-0000-7000-8000-000000000002','+05:30')$$, 'start someone elses run');
select cascade_run_start('aaaaaaaa-0000-7000-8000-000000000003','+05:30');
select cascade_step_done('ffffffff-0000-7000-8000-000000000001','Yes','+05:30');
select 'yes: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000003');
select 'dispatch delay/due ok: '||(select (starts_at - opened_at = interval '2 hours') and (due_at - starts_at = interval '1 hour') from cascade_step where key='go');
update cascade_run set title = 'Order 44 (rush)' where id = 'aaaaaaaa-0000-7000-8000-000000000003';
select pg_temp.who(:'R','raj@x.in');
select 'raj sees retitle: '||run_title from cascade_step where key='go';
select pg_temp.who(:'V','vishal@x.in');
with d as (delete from cascade_run where id='aaaaaaaa-0000-7000-8000-000000000003' returning 1) select 'running run deleted rows (must be 0): '||count(*) from d;
select cascade_run_close('aaaaaaaa-0000-7000-8000-000000000003','+05:30');
select 'closed: '||pg_temp.states('aaaaaaaa-0000-7000-8000-000000000003')||' run='||(select state from cascade_run where id='aaaaaaaa-0000-7000-8000-000000000003');
delete from cascade_run where id='aaaaaaaa-0000-7000-8000-000000000003';
select 'closed run deletable: '||(select count(*) from cascade_run where id='aaaaaaaa-0000-7000-8000-000000000003');
