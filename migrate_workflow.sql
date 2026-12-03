-- Cascade — workflows (session 164).
--
-- RUN THIS IN THE SUPABASE SQL EDITOR BEFORE INSTALLING BUILD 80. It needs
-- `migrate_offers.sql` to have been run first, because giving a whole workflow
-- to somebody rides the hand-off: the trigger at the bottom of this file
-- listens on `cascade_offer`.
--
-- Like every migration here it is written so that running it twice changes
-- nothing. `schema.sql` opens with `create table if not exists` and never
-- alters a table that already exists, which is why a new table needs its own
-- file.
--
-- ===========================================================================
-- THE DESIGN, SETTLED 2 DEC 2026, IN ONE PARAGRAPH.
--
-- A TEMPLATE is a recipe (`cascade_flow`): steps, waits, questions, loops,
-- people and relative dates. A RUN is the meal on the stove (`cascade_run` plus
-- one `cascade_step` row per step): real people, real dates, answers. A run
-- COPIES its template and never stays linked, so editing a template changes
-- future runs only. A temporary workflow is a run with no template. The run
-- belongs to one person, its OWNER, who alone may change it; every step has one
-- DOER, who may only finish it and answer its question. An empty doer means the
-- run's owner. SUPABASE MOVES THE RUN FORWARD, in `cascade_flow_settle`, so
-- Raj finishing his step opens Hazrat's while every other phone is switched off.
--
-- THIS REVERSES THE 17 AUG DECISION "ONE TABLE, NO EDGE TABLE". That design put
-- `waits_for` on `cascade_task`, and `cascade_task` is one owner, four policies:
-- Raj's phone cannot read the task his step waits on when it lives in somebody
-- else's account. Steps of one run belong to several people, so they need a row
-- that several people can see.
--
-- THE TASK STILL NEVER MOVES. A doer's step reaches his list as a task of his
-- OWN, written by his own app, carrying `step_id`. Alarms, pushes, ranking and
-- the calendar all work on that task unchanged, because it is an ordinary task.
--
-- ===========================================================================
-- THE FOUR BUILDING BLOCKS, AND WHAT EVERYTHING ELSE IS MADE OF.
--
--   step      who does what, and by when
--   wait      which state of which other step lets this one start:
--               {"step": key, "on": "done"}                    after it is done
--               {"step": key, "on": "done", "answer": "No"}    after it is done with that answer
--               {"step": key, "on": "overdue"}                 when it goes overdue (escalation)
--               {"step": key, "on": "exhausted"}               when its loop hits the limit
--             plus "cycle": true on a wait that closes a loop, set by the app at save.
--   question  a fork a person answers when they finish the step
--   repeat    `loop_answer` may send the work back `loop_limit` times; the next
--             time it is given, the loop is EXHAUSTED and only `exhausted`
--             waits fire
--
--   AND / OR  `need`: how many of the waits must be met. 0 means all of them.
--   TIMER     `delay_min`: minutes after the waits are met before it starts
--   DATES     `due_base` `start` (after the run starts) or `open` (after this
--             step starts), plus `due_min`. `none` means the doer's app dates it
--             for the day it arrives.
--
-- ===========================================================================
-- THE ONE RULE BORROWED RATHER THAN DERIVED: THE BRANCH NOT TAKEN.
--
-- When a question is answered `Yes`, the steps waiting on `No` will never run.
-- Left waiting they would hide for ever, and so would every step after the two
-- branches join again. So a wait has THREE states, not two:
--
--   met       the thing it waits for happened
--   dead      the thing it waits for can now never happen
--   pending   neither yet
--
-- A step whose every wait is dead is SKIPPED, and a skipped step is dead to the
-- steps after it. `need` counts against the waits still alive, so a join after
-- an if/else opens when its live branch arrives. Workflow engines call this
-- dead-path elimination; it is in here because without it every run with a
-- question in it would never finish.
--
-- FRESHNESS, which is what makes loops work without a second mechanism. Every
-- finishing event takes the next number from the run's `seq`. A wait counts
-- only when the thing it waits for finished AFTER the waiting step last did
-- (`fin_seq`). So a step that already ran is not set off again by the same old
-- event, and a step inside a loop IS set off by the new one.

alter table cascade_task
  -- WHICH WORKFLOW STEP THIS TASK IS, empty on every other task. Written by the
  -- doer's own app when the step reaches him. It is what lets finishing the
  -- task finish the step, and what lets his app remove the task when the step
  -- stops being his.
  add column if not exists step_id text not null default '';

create index if not exists cascade_task_step
  on cascade_task (owner, step_id)
  where step_id <> '';

-- ------------------------------------------------------------------ templates

create table if not exists cascade_flow (
  id                 uuid primary key,
  owner              uuid not null references auth.users(id) on delete cascade,
  title              text not null,
  -- The steps, in the same shape as the columns of `cascade_step` below, as a
  -- list. A template is read whole and written whole by one person, so a list
  -- in one row is the honest shape for it.
  steps              jsonb not null default '[]',
  created_at         timestamptz not null,
  created_at_offset  text not null,
  updated_at         timestamptz not null,
  updated_at_offset  text not null,
  constraint flow_title_present check (length(btrim(title)) > 0),
  constraint flow_steps_list check (jsonb_typeof(steps) = 'array')
);

create index if not exists cascade_flow_owner on cascade_flow (owner, updated_at desc);

alter table cascade_flow enable row level security;

-- PERSONAL, HIS ANSWER. Nobody reads anybody else's templates. A template
-- reaches another person only as a RUN they were given, which they may then
-- save as a template of their own.
drop policy if exists "flow all own" on cascade_flow;
create policy "flow all own" on cascade_flow
  for all to authenticated using (auth.uid() = owner) with check (auth.uid() = owner);

-- ----------------------------------------------------------------------- runs

create table if not exists cascade_run (
  id                 uuid primary key,
  -- THE RUN OWNER, accountable for the whole run and the only person who may
  -- change it. Moves only through a hand-off of the run's own task.
  owner              uuid not null references auth.users(id) on delete cascade,
  owner_email        text not null,
  title              text not null,
  -- The template it was copied from, if any. No foreign key: deleting a
  -- template must not touch a single run made from it.
  flow_id            uuid,
  -- The owner's own task for the whole run, which is the one row his list shows.
  task_id            uuid not null,
  -- waiting: made, not started (given to somebody who has not accepted yet)
  -- running: steps are moving
  -- done:    every step is done or skipped, and it closed itself
  -- closed:  the owner closed it early, and every open step was cancelled
  state              text not null default 'waiting',
  -- The run's clock of events. See FRESHNESS above.
  seq                integer not null default 0,
  -- The owner's UTC offset when the run was made, so a date this database
  -- computes can be written back with the offset beside it, as every instant
  -- in this project is.
  tz                 text not null default '+00:00',
  started_at         timestamptz,
  started_at_offset  text,
  closed_at          timestamptz,
  closed_at_offset   text,
  created_at         timestamptz not null,
  created_at_offset  text not null,
  updated_at         timestamptz not null,
  updated_at_offset  text not null,
  constraint run_state_known check (state in ('waiting', 'running', 'done', 'closed')),
  constraint run_title_present check (length(btrim(title)) > 0),
  constraint run_started_when_moving check (state = 'waiting' or started_at is not null or state = 'closed')
);

create index if not exists cascade_run_owner on cascade_run (owner, state);
create index if not exists cascade_run_task on cascade_run (task_id);

alter table cascade_run enable row level security;

drop policy if exists "run select own" on cascade_run;
create policy "run select own" on cascade_run
  for select to authenticated using (auth.uid() = owner);
drop policy if exists "run insert own" on cascade_run;
create policy "run insert own" on cascade_run
  for insert to authenticated with check (auth.uid() = owner);
drop policy if exists "run update own" on cascade_run;
create policy "run update own" on cascade_run
  for update to authenticated using (auth.uid() = owner) with check (auth.uid() = owner);
-- A RUNNING RUN IS CLOSED, NOT DELETED. Deleting one would make every open step
-- vanish from somebody's list with no word about why; closing it cancels them
-- and says so.
drop policy if exists "run delete own" on cascade_run;
create policy "run delete own" on cascade_run
  for delete to authenticated using (auth.uid() = owner and state <> 'running');

-- ---------------------------------------------------------------------- steps

create table if not exists cascade_step (
  id                 uuid primary key,
  run_id             uuid not null references cascade_run(id) on delete cascade,
  -- A NAME FOR THE STEP INSIDE ITS RUN, which is what waits point at. Stable
  -- across a rename, which a title is not.
  key                text not null,
  pos                integer not null default 0,
  title              text not null,
  -- Lower-cased. EMPTY MEANS THE RUN OWNER, his answer: so a run given to
  -- Samrat moves those steps to Samrat without anybody rewriting them.
  doer_email         text not null default '',

  -- THE DEFINITION. The owner writes these.
  need               integer not null default 0,
  waits              jsonb not null default '[]',
  question           text not null default '',
  answers            jsonb not null default '[]',
  loop_answer        text not null default '',
  loop_limit         integer not null default 0,
  cancel_rest        boolean not null default false,
  due_base           text not null default 'none',
  due_min            integer not null default 0,
  delay_min          integer not null default 0,

  -- THE ENGINE'S. Only `cascade_flow_settle` and the functions below write
  -- these, and `cascade_step_guard` refuses anybody else.
  state              text not null default 'waiting',
  round              integer not null default 0,
  answer             text not null default '',
  loop_count         integer not null default 0,
  exhausted          boolean not null default false,
  fin_seq            integer not null default 0,
  overdue_seq        integer not null default 0,
  overdue_round      integer not null default 0,
  opened_at          timestamptz,
  opened_at_offset   text,
  starts_at          timestamptz,
  starts_at_offset   text,
  due_at             timestamptz,
  due_at_offset      text,
  done_at            timestamptz,
  done_at_offset     text,
  done_by            text not null default '',

  -- COPIED FROM THE RUN so a doer can read them. HIS ANSWER: a doer sees his
  -- own step and the run's title and nothing else, and the run row is not his
  -- to read.
  run_title          text not null default '',
  owner_email        text not null default '',

  updated_at         timestamptz not null,
  updated_at_offset  text not null,

  constraint step_key_unique unique (run_id, key),
  constraint step_state_known check (state in ('waiting', 'open', 'done', 'skipped', 'cancelled')),
  constraint step_title_present check (length(btrim(title)) > 0),
  constraint step_waits_list check (jsonb_typeof(waits) = 'array'),
  constraint step_answers_list check (jsonb_typeof(answers) = 'array'),
  constraint step_due_base_known check (due_base in ('none', 'start', 'open')),
  constraint step_numbers_sane check (need >= 0 and loop_limit >= 0 and due_min >= 0 and delay_min >= 0),
  constraint step_loop_needs_question check (loop_answer = '' or question <> '')
);

create index if not exists cascade_step_run on cascade_step (run_id, pos);
create index if not exists cascade_step_doer on cascade_step (doer_email, state) where doer_email <> '';

alter table cascade_step enable row level security;

-- READ: the run's owner sees every step; a named doer sees his own and nothing
-- else. Addressed by email out of the JWT, with no directory, as offers are.
drop policy if exists "step select mine" on cascade_step;
create policy "step select mine" on cascade_step
  for select to authenticated using (
    exists (select 1 from cascade_run r where r.id = run_id and r.owner = auth.uid())
    or (doer_email <> '' and doer_email = lower(coalesce(auth.jwt() ->> 'email', '')))
  );

-- WRITE: the run's owner only, his answer ("run owner only, since it is simple
-- to track that way"). A doer finishes a step through `cascade_step_done`,
-- which checks who is calling.
drop policy if exists "step insert owner" on cascade_step;
create policy "step insert owner" on cascade_step
  for insert to authenticated with check (
    exists (select 1 from cascade_run r where r.id = run_id and r.owner = auth.uid())
  );
drop policy if exists "step update owner" on cascade_step;
create policy "step update owner" on cascade_step
  for update to authenticated using (
    exists (select 1 from cascade_run r where r.id = run_id and r.owner = auth.uid())
  ) with check (
    exists (select 1 from cascade_run r where r.id = run_id and r.owner = auth.uid())
  );
drop policy if exists "step delete owner" on cascade_step;
create policy "step delete owner" on cascade_step
  for delete to authenticated using (
    exists (select 1 from cascade_run r where r.id = run_id and r.owner = auth.uid())
  );

-- ===========================================================================
-- WHO MAY CHANGE WHICH COLUMNS. Row-level security says WHO may write a row and
-- cannot say WHICH COLUMNS; `cascade_offer_guard` is the precedent. The owner
-- may write the definition and never the engine's columns. The engine sets a
-- transaction-local flag while it works, and nothing a client can call through
-- the API can set it: `set_config` lives in `pg_catalog`, which PostgREST does
-- not expose.

create or replace function cascade_engine_on() returns boolean
language sql stable as $$
  select coalesce(current_setting('cascade.engine', true), '') = 'on'
$$;

create or replace function cascade_run_guard() returns trigger
language plpgsql as $$
begin
  if cascade_engine_on() then return new; end if;
  if tg_op = 'INSERT' then
    if new.state <> 'waiting' or new.seq <> 0 or new.started_at is not null or new.closed_at is not null then
      raise exception 'cascade_run: a run is made waiting and started with cascade_run_start';
    end if;
    new.owner_email := lower(btrim(new.owner_email));
    return new;
  end if;
  -- THE OWNER MAY RENAME IT AND NOTHING ELSE. Starting, closing and handing it
  -- over each have their own door below, because each moves other rows too.
  if (new.owner, new.owner_email, new.flow_id, new.task_id, new.state, new.seq, new.tz,
      new.started_at, new.closed_at)
     is distinct from
     (old.owner, old.owner_email, old.flow_id, old.task_id, old.state, old.seq, old.tz,
      old.started_at, old.closed_at) then
    raise exception 'cascade_run: only the title can be edited; start, close and hand-over have their own calls';
  end if;
  return new;
end;
$$;

drop trigger if exists cascade_run_guard on cascade_run;
create trigger cascade_run_guard
  before insert or update on cascade_run
  for each row execute function cascade_run_guard();

-- A RENAMED RUN IS RENAMED FOR ITS DOERS TOO, who read the title off their step.
create or replace function cascade_run_retitle() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform set_config('cascade.engine', 'on', true);
  update cascade_step set run_title = new.title, owner_email = new.owner_email
   where run_id = new.id;
  perform set_config('cascade.engine', '', true);
  return null;
end;
$$;

drop trigger if exists cascade_run_retitle on cascade_run;
create trigger cascade_run_retitle
  after update of title on cascade_run
  for each row when (old.title is distinct from new.title)
  execute function cascade_run_retitle();

create or replace function cascade_step_guard() returns trigger
language plpgsql as $$
declare
  r cascade_run;
begin
  if cascade_engine_on() then
    return case when tg_op = 'DELETE' then old else new end;
  end if;

  select * into r from cascade_run where id = case when tg_op = 'DELETE' then old.run_id else new.run_id end;
  if not found then
    -- THE RUN ITSELF IS BEING DELETED and its steps are going with it, which
    -- the run's own delete policy has already allowed.
    if tg_op = 'DELETE' then return old; end if;
    raise exception 'cascade_step: no such run';
  end if;
  if r.state in ('done', 'closed') then
    raise exception 'cascade_step: the run is %, and a finished run is not edited', r.state;
  end if;

  if tg_op = 'DELETE' then
    -- A step somebody is working on is not pulled out from under them. Close
    -- the run, or let the step finish.
    if old.state not in ('waiting', 'skipped') then
      raise exception 'cascade_step: only a step that has not started can be removed';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if new.state <> 'waiting' or new.round <> 0 or new.answer <> '' or new.loop_count <> 0
       or new.exhausted or new.fin_seq <> 0 or new.overdue_seq <> 0 or new.overdue_round <> 0
       or new.opened_at is not null or new.starts_at is not null or new.due_at is not null
       or new.done_at is not null or new.done_by <> '' then
      raise exception 'cascade_step: a new step starts waiting; the engine moves it';
    end if;
    new.doer_email := lower(btrim(new.doer_email));
    new.run_title := r.title;
    new.owner_email := r.owner_email;
    return new;
  end if;

  -- UPDATE. The definition may change; the engine's columns may not.
  if (new.run_id, new.key, new.state, new.round, new.answer, new.loop_count, new.exhausted,
      new.fin_seq, new.overdue_seq, new.overdue_round, new.opened_at, new.starts_at,
      new.due_at, new.done_at, new.done_by)
     is distinct from
     (old.run_id, old.key, old.state, old.round, old.answer, old.loop_count, old.exhausted,
      old.fin_seq, old.overdue_seq, old.overdue_round, old.opened_at, old.starts_at,
      old.due_at, old.done_at, old.done_by) then
    raise exception 'cascade_step: the engine owns where a step has got to; edit what it is instead';
  end if;
  new.doer_email := lower(btrim(new.doer_email));
  new.run_title := r.title;
  new.owner_email := r.owner_email;
  return new;
end;
$$;

drop trigger if exists cascade_step_guard on cascade_step;
create trigger cascade_step_guard
  before insert or update or delete on cascade_step
  for each row execute function cascade_step_guard();

-- ===========================================================================
-- THE ENGINE.

/** The address of whoever is calling, as every policy here compares it. */
create or replace function cascade_my_email() returns text
language sql stable as $$
  select lower(coalesce(auth.jwt() ->> 'email', ''))
$$;

/** The next number on a run's event clock. */
create or replace function cascade_flow_tick_seq(p_run uuid) returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare s integer;
begin
  update cascade_run set seq = seq + 1 where id = p_run returning seq into s;
  return s;
end;
$$;

/**
 * met, dead or pending: one wait of step `y`, read against the step it names.
 * The comments at the top of this file are the specification.
 */
create or replace function cascade_wait_status(y cascade_step, w jsonb) returns text
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  x cascade_step;
  kind text := coalesce(nullif(w ->> 'on', ''), 'done');
  want text := coalesce(w ->> 'answer', '');
  looping boolean;
begin
  select * into x from cascade_step where run_id = y.run_id and key = w ->> 'step';
  -- A WAIT ON A STEP THAT IS NOT THERE COUNTS AS MET the first time (17 Aug:
  -- the alternative hides the step for ever with nothing on screen) and as
  -- nothing after that, so a missing step cannot set a loop spinning.
  if not found then
    return case when y.round = 0 then 'met' else 'dead' end;
  end if;

  if kind = 'overdue' then
    if x.overdue_seq > y.fin_seq then return 'met'; end if;
    if x.state in ('done', 'skipped', 'cancelled') and x.fin_seq > y.fin_seq then return 'dead'; end if;
    return 'pending';
  end if;

  if x.state in ('waiting', 'open') then return 'pending'; end if;
  -- Finished, but before this step last finished: an event already spent.
  if x.fin_seq <= y.fin_seq then return 'pending'; end if;
  if x.state in ('skipped', 'cancelled') then return 'dead'; end if;

  -- Done. A loop answer that has not used up its limit means the question will
  -- be asked again, so nothing is final yet except the branch it loops into.
  looping := x.loop_answer <> '' and x.answer = x.loop_answer and not x.exhausted;

  if kind = 'exhausted' then
    if x.exhausted then return 'met'; end if;
    return case when looping then 'pending' else 'dead' end;
  end if;

  if want = '' then
    return case when looping then 'pending' else 'met' end;
  end if;
  if x.answer = want then
    -- The loop answer given once too often goes to the exit, not round again.
    return case when x.exhausted then 'dead' else 'met' end;
  end if;
  return case when looping then 'pending' else 'dead' end;
end;
$$;

/** Open one step: a new round, its start after the delay, its due date. */
create or replace function cascade_flow_open(p_step uuid, p_now timestamptz) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s cascade_step;
  r cascade_run;
  starts timestamptz;
  due timestamptz;
begin
  select * into s from cascade_step where id = p_step;
  select * into r from cascade_run where id = s.run_id;
  starts := p_now + make_interval(mins => s.delay_min);
  due := case s.due_base
           when 'start' then coalesce(r.started_at, p_now) + make_interval(mins => s.due_min)
           when 'open'  then starts + make_interval(mins => s.due_min)
           else null
         end;
  -- A DATE ALREADY GONE IS STILL THE DATE. A step dated "1 day after the run
  -- starts" that opens on day 3 is two days overdue, and saying so is the
  -- truth the owner needs.
  update cascade_step set
    state = 'open',
    round = round + 1,
    answer = '',
    exhausted = false,
    opened_at = p_now, opened_at_offset = r.tz,
    starts_at = starts, starts_at_offset = r.tz,
    due_at = due, due_at_offset = case when due is null then null else r.tz end,
    done_at = null, done_at_offset = null, done_by = '',
    updated_at = p_now, updated_at_offset = r.tz
  where id = p_step;
end;
$$;

/**
 * MOVE A RUN AS FAR AS IT CAN GO, and close it when it has gone all the way.
 *
 * Runs until nothing changes. Runs are a handful of steps, so reading every
 * step on every pass costs nothing and keeps this one loop anybody can read.
 */
create or replace function cascade_flow_settle(p_run uuid, p_now timestamptz) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  r cascade_run;
  y cascade_step;
  x cascade_step;
  w jsonb;
  st text;
  n integer; met integer; dead integer; k integer; avail integer;
  changed boolean;
  reentry boolean;
  pass integer := 0;
  s integer;
begin
  perform set_config('cascade.engine', 'on', true);
  select * into r from cascade_run where id = p_run;
  if not found or r.state <> 'running' then
    perform set_config('cascade.engine', '', true);
    return;
  end if;

  loop
    pass := pass + 1;
    if pass > 500 then raise exception 'cascade_flow_settle: run % did not settle', p_run; end if;
    changed := false;

    for y in select * from cascade_step where run_id = p_run order by pos, key loop
      -- Re-read: an earlier step in this pass may have moved this one.
      select * into y from cascade_step where id = y.id;
      if y.state in ('open', 'cancelled') then continue; end if;

      n := jsonb_array_length(y.waits);
      met := 0; dead := 0; reentry := false;
      for w in select * from jsonb_array_elements(y.waits) loop
        st := cascade_wait_status(y, w);
        if st = 'met' then
          met := met + 1;
          if coalesce((w ->> 'cycle')::boolean, false) then reentry := true; end if;
        elsif st = 'dead' then
          dead := dead + 1;
        end if;
      end loop;

      if y.state = 'waiting' then
        if n = 0 then
          perform cascade_flow_open(y.id, p_now); changed := true; continue;
        end if;
        avail := n - dead;
        if avail = 0 then
          s := cascade_flow_tick_seq(p_run);
          update cascade_step set state = 'skipped', fin_seq = s, updated_at = p_now, updated_at_offset = r.tz
           where id = y.id;
          changed := true; continue;
        end if;
        k := case when y.need <= 0 or y.need > n then n else y.need end;
        if met >= least(k, avail) then
          perform cascade_flow_open(y.id, p_now); changed := true;
          -- OR, AND THE OTHERS ARE NO LONGER WANTED (his option per step).
          if y.cancel_rest and k < n then
            for w in select * from jsonb_array_elements(y.waits) loop
              if coalesce((w ->> 'cycle')::boolean, false) then continue; end if;
              select * into x from cascade_step where run_id = p_run and key = w ->> 'step';
              if found and x.state in ('waiting', 'open') then
                s := cascade_flow_tick_seq(p_run);
                update cascade_step
                   set state = case when x.state = 'open' then 'cancelled' else 'skipped' end,
                       fin_seq = s, updated_at = p_now, updated_at_offset = r.tz
                 where id = x.id;
              end if;
            end loop;
          end if;
        end if;
        continue;
      end if;

      -- Done or skipped: only a loop brings it back, and only through a wait
      -- that closes the loop.
      if reentry then
        perform cascade_flow_open(y.id, p_now); changed := true;
      end if;
    end loop;

    if not changed then
      -- NOTHING IS OPEN AND SOMETHING IS STILL WAITING, which means nothing can
      -- ever happen to it: only an open step produces an event. Skipped, so the
      -- run can finish rather than sit on the owner's list for ever.
      if not exists (select 1 from cascade_step where run_id = p_run and state = 'open')
         and exists (select 1 from cascade_step where run_id = p_run and state = 'waiting') then
        for y in select * from cascade_step where run_id = p_run and state = 'waiting' loop
          s := cascade_flow_tick_seq(p_run);
          update cascade_step set state = 'skipped', fin_seq = s, updated_at = p_now, updated_at_offset = r.tz
           where id = y.id;
        end loop;
        changed := true;
      end if;
    end if;

    exit when not changed;
  end loop;

  -- HIS ANSWER: THE MAIN TASK TICKS ITSELF OFF WHEN EVERY STEP IS DONE OR
  -- SKIPPED. The owner's app sees `done` and closes his task.
  if not exists (select 1 from cascade_step where run_id = p_run and state in ('waiting', 'open')) then
    update cascade_run set state = 'done', closed_at = p_now, closed_at_offset = r.tz,
                           updated_at = p_now, updated_at_offset = r.tz
     where id = p_run;
  end if;
  perform set_config('cascade.engine', '', true);
end;
$$;

-- ===========================================================================
-- THE DOORS A CLIENT MAY CALL. Each checks who is calling, because each runs
-- with the rights of the database's owner.

/** Start a run its owner has made. */
create or replace function cascade_run_start(p_run uuid, p_offset text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r cascade_run;
begin
  select * into r from cascade_run where id = p_run for update;
  if not found or r.owner <> auth.uid() then raise exception 'cascade_run_start: not your run'; end if;
  if r.state <> 'waiting' then raise exception 'cascade_run_start: the run is already %', r.state; end if;
  if not exists (select 1 from cascade_step where run_id = p_run) then
    raise exception 'cascade_run_start: a workflow needs at least one step';
  end if;
  perform set_config('cascade.engine', 'on', true);
  update cascade_run set state = 'running', started_at = now(), started_at_offset = coalesce(p_offset, tz),
                         tz = coalesce(p_offset, tz), updated_at = now(), updated_at_offset = coalesce(p_offset, tz)
   where id = p_run;
  perform cascade_flow_settle(p_run, now());
end;
$$;

/**
 * A DOER FINISHES HIS STEP, answering its question if it has one.
 *
 * The only write a doer makes, his answer: doers mark done and answer, and
 * nothing else. An empty doer means the run's owner.
 */
create or replace function cascade_step_done(p_step uuid, p_answer text, p_offset text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  s cascade_step;
  r cascade_run;
  me text := cascade_my_email();
  ans text := btrim(coalesce(p_answer, ''));
  q integer;
  exh boolean := false;
  cnt integer;
begin
  select * into s from cascade_step where id = p_step for update;
  if not found then raise exception 'cascade_step_done: no such step'; end if;
  select * into r from cascade_run where id = s.run_id for update;
  if not ((s.doer_email <> '' and s.doer_email = me) or (s.doer_email = '' and r.owner = auth.uid())) then
    raise exception 'cascade_step_done: this step is not yours';
  end if;
  if r.state <> 'running' then raise exception 'cascade_step_done: the workflow is %', r.state; end if;
  -- ALREADY DONE IS SUCCESS. A reply lost on the way back leaves the step done
  -- and the phone asking again; the thing he asked for is true.
  if s.state = 'done' then return; end if;
  if s.state <> 'open' then raise exception 'cascade_step_done: the step is %', s.state; end if;
  if s.question <> '' then
    if ans = '' then raise exception 'cascade_step_done: "%" needs an answer', s.question; end if;
    if not (s.answers ? ans) then raise exception 'cascade_step_done: "%" is not one of its answers', ans; end if;
  else
    ans := '';
  end if;

  cnt := s.loop_count;
  if s.loop_answer <> '' and ans = s.loop_answer then
    -- `loop_limit` is how many times the work may go BACK. The next time the
    -- answer is given, it goes to the exit instead.
    if cnt >= s.loop_limit then exh := true; else cnt := cnt + 1; end if;
  end if;

  perform set_config('cascade.engine', 'on', true);
  q := cascade_flow_tick_seq(r.id);
  update cascade_step set
    state = 'done', answer = ans, fin_seq = q,
    loop_count = cnt, exhausted = exh,
    done_at = now(), done_at_offset = coalesce(p_offset, r.tz), done_by = me,
    updated_at = now(), updated_at_offset = coalesce(p_offset, r.tz)
  where id = p_step;
  perform cascade_flow_settle(r.id, now());
end;
$$;

/** HIS ANSWER: closing early cancels every open step, for everyone. */
create or replace function cascade_run_close(p_run uuid, p_offset text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r cascade_run; y cascade_step; q integer;
begin
  select * into r from cascade_run where id = p_run for update;
  if not found or r.owner <> auth.uid() then raise exception 'cascade_run_close: not your run'; end if;
  if r.state in ('done', 'closed') then return; end if;
  perform set_config('cascade.engine', 'on', true);
  for y in select * from cascade_step where run_id = p_run and state in ('waiting', 'open') loop
    q := cascade_flow_tick_seq(p_run);
    update cascade_step set state = 'cancelled', fin_seq = q,
                            updated_at = now(), updated_at_offset = coalesce(p_offset, r.tz)
     where id = y.id;
  end loop;
  update cascade_run set state = 'closed', closed_at = now(), closed_at_offset = coalesce(p_offset, r.tz),
                         updated_at = now(), updated_at_offset = coalesce(p_offset, r.tz)
   where id = p_run;
  perform set_config('cascade.engine', '', true);
end;
$$;

/** After the owner edits a running run: move it as far as the edit allows. */
create or replace function cascade_run_settle(p_run uuid) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare r cascade_run;
begin
  select * into r from cascade_run where id = p_run;
  if not found or r.owner <> auth.uid() then raise exception 'cascade_run_settle: not your run'; end if;
  perform cascade_flow_settle(p_run, now());
end;
$$;

/**
 * OVERDUE, WHICH NEEDS A CLOCK AND NOT A PRESS. An open step past its due date
 * is marked overdue once per round, and anything waiting on that (escalation:
 * "quote not in by Friday, call the supplier") moves.
 *
 * Run every five minutes by `pg_cron` where it is switched on, and called by
 * every app on every refresh as well, so it works without it whenever anybody
 * in the run opens Cascade. Harmless to call as often as anybody likes.
 */
create or replace function cascade_flow_tick() returns integer
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  y cascade_step;
  q integer;
  moved integer := 0;
  runs uuid[] := '{}';
  rid uuid;
begin
  perform set_config('cascade.engine', 'on', true);
  for y in
    select s.* from cascade_step s join cascade_run r on r.id = s.run_id
     where r.state = 'running' and s.state = 'open'
       and s.due_at is not null and s.due_at < now()
       and s.overdue_round < s.round
  loop
    q := cascade_flow_tick_seq(y.run_id);
    update cascade_step set overdue_seq = q, overdue_round = round where id = y.id;
    moved := moved + 1;
    if not (y.run_id = any(runs)) then runs := runs || y.run_id; end if;
  end loop;
  foreach rid in array runs loop
    perform cascade_flow_settle(rid, now());
  end loop;
  perform set_config('cascade.engine', '', true);
  return moved;
end;
$$;

-- ===========================================================================
-- GIVING THE WHOLE RUN AWAY RIDES THE HAND-OFF, his answer: it needs Accept,
-- exactly as handing over a task does. The run's own task is what is offered.
-- When the offer is accepted, the run follows the task: the accepter becomes
-- its owner, and a run that had not started starts. Steps with no doer named
-- move with it, because an empty doer means whoever owns the run.
--
-- AFTER the offer's own guard has allowed the move, so this never fires on an
-- accept the database refused.
create or replace function cascade_offer_moves_run() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare r cascade_run;
begin
  select * into r from cascade_run
   where task_id = new.task_id and owner = new.from_owner and state in ('waiting', 'running')
   for update;
  if not found then return null; end if;
  perform set_config('cascade.engine', 'on', true);
  update cascade_run set
    owner = new.to_owner,
    owner_email = lower(new.to_email),
    task_id = coalesce(new.accepted_task_id, r.task_id),
    updated_at = now(), updated_at_offset = coalesce(new.updated_at_offset, r.tz)
  where id = r.id;
  update cascade_step set owner_email = lower(new.to_email) where run_id = r.id;
  if r.state = 'waiting' then
    update cascade_run set state = 'running', started_at = now(),
                           started_at_offset = coalesce(new.updated_at_offset, r.tz)
     where id = r.id;
    perform cascade_flow_settle(r.id, now());
  end if;
  perform set_config('cascade.engine', '', true);
  return null;
end;
$$;

drop trigger if exists cascade_offer_moves_run on cascade_offer;
create trigger cascade_offer_moves_run
  after update on cascade_offer
  for each row when (old.state = 'offered' and new.state = 'accepted' and new.to_owner is not null)
  execute function cascade_offer_moves_run();

-- ===========================================================================
-- GRANTS. The tables to `authenticated`, as everything here. The four doors to
-- `authenticated`. The engine's insides to NOBODY: they run with the owner's
-- rights and check nothing about the caller, so only the doors may reach them.

grant select, insert, update, delete on cascade_flow to authenticated;
grant select, insert, update, delete on cascade_run  to authenticated;
grant select, insert, update, delete on cascade_step to authenticated;

-- SUPABASE GRANTS EXECUTE ON EVERY NEW FUNCTION TO `anon` AND `authenticated`
-- BY DEFAULT, through its default privileges, so revoking from `public` alone
-- would leave `cascade_flow_open` callable by any signed-in person on any step.
-- Each role is named.
revoke all on function cascade_flow_settle(uuid, timestamptz)   from public, anon, authenticated;
revoke all on function cascade_flow_open(uuid, timestamptz)     from public, anon, authenticated;
revoke all on function cascade_flow_tick_seq(uuid)              from public, anon, authenticated;
revoke all on function cascade_wait_status(cascade_step, jsonb) from public, anon, authenticated;
revoke all on function cascade_run_retitle()                    from public, anon, authenticated;
revoke all on function cascade_offer_moves_run()                from public, anon, authenticated;

revoke all on function cascade_run_start(uuid, text)       from public, anon;
revoke all on function cascade_step_done(uuid, text, text) from public, anon;
revoke all on function cascade_run_close(uuid, text)       from public, anon;
revoke all on function cascade_run_settle(uuid)            from public, anon;
revoke all on function cascade_flow_tick()                 from public, anon;

grant execute on function cascade_run_start(uuid, text)        to authenticated;
grant execute on function cascade_step_done(uuid, text, text)  to authenticated;
grant execute on function cascade_run_close(uuid, text)        to authenticated;
grant execute on function cascade_run_settle(uuid)             to authenticated;
grant execute on function cascade_flow_tick()                  to authenticated;

-- ===========================================================================
-- THE FIVE-MINUTE CLOCK, IF THERE IS ONE. `pg_cron` is switched on in the
-- Supabase dashboard (Database, Extensions, pg_cron). Without it this block
-- does nothing and the apps' own calls to `cascade_flow_tick` are the clock,
-- which is enough whenever somebody in the run opens Cascade.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'cascade-flow-tick';
    perform cron.schedule('cascade-flow-tick', '*/5 * * * *', 'select public.cascade_flow_tick()');
  end if;
end;
$$;
