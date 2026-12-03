// Cascade — the workflow tables, talked to.
//
// `flow.js` holds every rule a phone follows and decides; this file makes the
// calls and does what it is told. The rules that MOVE a run live in the
// database (`cascade_flow_settle`), which is the whole reason a run keeps going
// while every phone in it is switched off.
//
// ===========================================================================
// NOT LOCAL-FIRST, AND THE REASON IS THE ONE SESSION 159 GAVE FOR OFFERS.
//
// A task is a thought and needs no network. A workflow is a set of messages to
// other people. Making one, changing one, and finishing a step all need the
// database's answer, because the database is what tells Hazrat his step has
// arrived. So each of those presses waits for the server and says plainly when
// there is none. What IS local is everything a person does with the tasks the
// steps become: those are ordinary tasks, and finishing one with no signal is
// remembered and reported on the next sweep.
//
// THE TASK NEVER MOVES, as with offers. A step reaches its doer as a task his
// OWN app writes (`plan().take`), and a step that stops being his leaves his
// list because his own app removes it (`plan().remove`). Nobody's app writes a
// row under anybody else's account.

const v = new URL(import.meta.url).search;
const { client } = await import(`./supabase.js${v}`);
const { account } = await import(`./auth.js${v}`);
const { partAConfig } = await import(`./config.js${v}`);
const { tasks } = await import(`./store.select.js${v}`);
const { makeStore } = await import(`./store.js${v}`);
const { nowLocal } = await import(`./mvp.clock.js${v}`);
const { alarmCleared } = await import(`./alarm.js${v}`);
const F = await import(`./flow.js${v}`);
const people = await import(`./people.bridge.js${v}`);
const offers = await import(`./offer.bridge.js${v}`);

/** What the server last said, so the screens draw with no signal. */
const flowCache = makeStore("flow");
const runCache = makeStore("run");
const stepCache = makeStore("step");
/**
 * THE ANSWER A DOER GAVE, kept until the server has it. Keyed by the step's
 * task id. Local only: once the step is reported, the step row holds it.
 */
const answerCache = makeStore("stepanswer");

/** Steps that reached him from somebody he does not know, from the last sweep. */
let heldNow = [];

const announce = (what) => window.dispatchEvent(new CustomEvent("cascade:flows-changed", { detail: what }));
const tell = (text) => window.dispatchEvent(new CustomEvent("cascade:flow-said", { detail: text }));
const offset = () => F.offsetOf(nowLocal());

async function ownerId() {
  const local = account.knownId();
  if (local) return local;
  const who = await account.current().catch(() => null);
  return who?.id ?? null;
}

export function myEmail() {
  return F.normalise(account.knownEmail() || "");
}

/**
 * The database's own words, with one exception: a table that does not exist
 * means the migration has not been run, and saying THAT is the only useful
 * sentence for it.
 */
function why(error) {
  const text = error?.message || String(error ?? "");
  if (/cascade_(flow|run|step)|function cascade_/.test(text) && /does not exist|not find|schema cache/i.test(text)) {
    return "Workflows are not set up on the server yet. Run migrate_workflow.sql in Supabase.";
  }
  return text || "That did not work.";
}

/** Replace a cache with what the server returned. Absence is the tombstone. */
async function put(cache, list) {
  const had = new Map((await cache.all()).map((r) => [r.id, r]));
  for (const rec of list) {
    if (had.has(rec.id)) await cache.update(rec.id, rec);
    else await cache.add(rec);
    had.delete(rec.id);
  }
  for (const id of had.keys()) await cache.remove(id);
}

// -------------------------------------------------------------------- reads

export async function knownFlows() {
  return (await flowCache.all()).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}
export async function knownRuns() {
  return (await runCache.all()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
}
export async function knownSteps() {
  return await stepCache.all();
}
/** Steps held back because they came from somebody he does not know. */
export function held() {
  return heldNow;
}

/**
 * Read everything this account may see, then do what it means on this phone.
 *
 * THE TICK FIRST: it marks overdue steps and moves the runs waiting on them, so
 * the read that follows sees the result. It fails quietly on a project where the
 * migration has not been run, and the read then says so properly.
 */
export async function refresh() {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  await sb.rpc("cascade_flow_tick").then(() => {}, () => {});
  const [f, r, s] = await Promise.all([
    sb.from("cascade_flow").select("*"),
    sb.from("cascade_run").select("*"),
    sb.from("cascade_step").select("*"),
  ]);
  const bad = f.error || r.error || s.error;
  if (bad) return { ok: false, why: why(bad) };
  await put(flowCache, (f.data ?? []).map((row) => F.recordOf(row, F.INSTANTS.flow)));
  await put(runCache, (r.data ?? []).map((row) => F.recordOf(row, F.INSTANTS.run)));
  await put(stepCache, (s.data ?? []).map((row) => F.recordOf(row, F.INSTANTS.step)));
  announce("pulled");
  await collect(true);
  return { ok: true };
}

/**
 * THE DOER'S HALF, AND THE OWNER'S ONE LINE OF IT. `F.plan` decides; this does.
 *
 * `complete` is true only straight after a pull that read all three tables.
 * Without it nothing is removed: a step missing from a failed read is not a
 * step that went away.
 */
export async function collect(complete) {
  const me = myEmail();
  if (!me) return;
  const now = nowLocal();
  const all = await tasks.all();
  const steps = await stepCache.all();
  const known = await knownFn(all, steps);
  const blocked = new Set((await people.blocks()).map((b) => F.normalise(b?.email)));
  const p = F.plan({ steps, tasks: all, me, now, known, complete });
  let wrote = false;

  for (const s of p.take) {
    try {
      await tasks.add(F.fromStep(s, { now, config: partAConfig }));
      wrote = true;
    } catch (e) {
      // Already there: another device took it a moment ago and the sync
      // brought it in. The step is taken, which is what was wanted.
      console.warn("flow: step not added —", e?.message ?? e);
    }
  }
  for (const t of p.remove) {
    await tasks.remove(t.id).catch(() => {});
    wrote = true;
  }
  for (const t of p.cancel) {
    await tasks.update(t.id, alarmCleared({ ...t, task_state: "cancelled", closed_at: now, updated_at: now })).catch(() => {});
    wrote = true;
  }
  for (const t of p.finish) {
    await tasks.update(t.id, alarmCleared({ ...t, task_state: "done", closed_at: now, updated_at: now })).catch(() => {});
    wrote = true;
  }
  // A BLOCKED SENDER'S STEPS ARE NEVER SHOWN, the same silence a blocked
  // sender's hand-off gets.
  heldNow = p.hold.filter((s) => !blocked.has(F.normalise(s.owner_email)));

  // HIS ANSWER: THE MAIN TASK TICKS ITSELF OFF WHEN EVERY STEP IS DONE OR
  // SKIPPED. The database closes the run; this closes his task for it.
  const mine = await ownerId();
  for (const run of await runCache.all()) {
    if (run.owner !== mine || run.state !== "done") continue;
    const t = all.find((x) => x.id === run.task_id);
    if (t && t.task_state === "ready") {
      await tasks.update(t.id, alarmCleared({ ...t, task_state: "done", closed_at: now, updated_at: now })).catch(() => {});
      wrote = true;
    }
  }
  if (wrote) window.dispatchEvent(new CustomEvent("cascade:store-changed", { detail: "workflow" }));
  announce("collected");
}

async function knownFn(all, steps) {
  const ctx = {
    me: myEmail(),
    offers: await offers.known().catch(() => []),
    contacts: await people.contacts().catch(() => []),
    tasks: all,
    steps,
  };
  return (email) => F.knownSender(email, ctx);
}

/**
 * WHAT HIS CLOSED TASKS OWE THE SERVER, sent. Runs after every task write,
 * whichever part of the app made it: the list's Done, the lock screen's DONE and
 * CANCEL, and the catch-up all fire the same event, so the rule lives once here
 * and no closer has to remember it (session 143's lesson, kept).
 */
let busy = false;
let again = false;
export async function report() {
  if (busy) { again = true; return; }
  busy = true;
  try {
    do {
      again = false;
      await reportOnce();
    } while (again);
  } finally {
    busy = false;
  }
}

async function reportOnce() {
  const sb = client();
  if (!sb) return;
  const all = await tasks.all();
  const steps = await stepCache.all();
  const answers = Object.fromEntries((await answerCache.all()).map((a) => [a.id, a.answer]));
  const o = F.owed({ steps, tasks: all, answers });
  const now = nowLocal();
  let moved = false;

  for (const { task, step, answer } of o.report) {
    const { error } = await sb.rpc("cascade_step_done", { p_step: step.id, p_answer: answer, p_offset: offset() });
    if (error) {
      // KEPT, NOT DROPPED. The task stays done here and the report is tried on
      // the next write or sweep. Said once, in the database's own words.
      tell(`"${task.title}" is done here but the workflow has not heard yet: ${why(error)}`);
      continue;
    }
    await stepCache.update(step.id, { ...step, state: "done", answer }).catch(() => {});
    await answerCache.remove(task.id).catch(() => {});
    moved = true;
  }

  for (const t of o.reopen) {
    // HIS ANSWER: A DOER CANNOT DECLINE. The bin, or the lock screen's CANCEL,
    // on a workflow step puts it straight back, and says who can change it.
    await tasks.update(t.id, { ...t, task_state: "ready", closed_at: null, updated_at: now });
    tell(`"${t.title}" is a workflow step, so it cannot be cancelled here. The workflow's owner can change or close it.`);
  }
  for (const t of o.ask) {
    const s = steps.find((x) => x.id === t.step_id);
    await tasks.update(t.id, { ...t, task_state: "ready", closed_at: null, updated_at: now });
    tell(`"${t.title}" needs an answer first: ${s?.question ?? "its question"}`);
  }

  // THE OWNER CLOSING HIS MAIN TASK CLOSES THE RUN, his answer: closing early
  // cancels every open step for everyone. Whichever press closed the task.
  const mine = await ownerId();
  for (const run of await runCache.all()) {
    if (run.owner !== mine || (run.state !== "running" && run.state !== "waiting")) continue;
    const t = all.find((x) => x.id === run.task_id);
    if (!t || (t.task_state !== "done" && t.task_state !== "cancelled")) continue;
    const { error } = await sb.rpc("cascade_run_close", { p_run: run.id, p_offset: offset() });
    if (error) { tell(`The workflow "${run.title}" could not be closed: ${why(error)}`); continue; }
    await runCache.update(run.id, { ...run, state: "closed" }).catch(() => {});
    moved = true;
  }

  if (moved) await refresh().catch(() => {});
}

// -------------------------------------------------------------------- writes

/** Keep the answer a doer gave until the server has it. */
export async function rememberAnswer(taskId, answer) {
  const rec = { id: taskId, answer: String(answer ?? "") };
  const had = (await answerCache.all()).some((a) => a.id === taskId);
  if (had) await answerCache.update(taskId, rec);
  else await answerCache.add(rec);
}

/** Save a template, new or changed. */
export async function saveFlow({ id, title, steps }) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const owner = await ownerId();
  if (!owner) return { ok: false, why: "Not signed in." };
  const problems = F.problemsIn(steps);
  if (!String(title ?? "").trim()) problems.unshift("The template needs a name.");
  if (problems.length) return { ok: false, why: problems[0], problems };
  const now = nowLocal();
  const had = id ? (await flowCache.all()).find((f) => f.id === id) : null;
  const flow = F.makeFlow({ id: id || crypto.randomUUID(), owner, title, steps, now });
  if (had) flow.created_at = had.created_at;
  const { error } = await sb.from("cascade_flow").upsert(F.rowOf(flow, F.FLOW_COLUMNS, F.INSTANTS.flow));
  if (error) return { ok: false, why: why(error) };
  if (had) await flowCache.update(flow.id, flow);
  else await flowCache.add(flow);
  announce("flow-saved");
  return { ok: true, flow };
}

export async function deleteFlow(id) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const { error } = await sb.from("cascade_flow").delete().eq("id", id);
  if (error) return { ok: false, why: why(error) };
  await flowCache.remove(id);
  announce("flow-deleted");
  return { ok: true };
}

const STEP_SENT = ["id", "run_id", "pos", ...F.STEP_DEFINITION, "updated_at"];

/**
 * START A WORKFLOW ON A TASK. The task is the run's own row on its owner's list.
 *
 * `giveTo` hands the whole run to somebody with the hand-off, his answer: it
 * needs their Accept, and it starts when they accept. Otherwise it starts now.
 */
export async function startRun({ task, steps, title, flowId, giveTo }) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const owner = await ownerId();
  const me = myEmail();
  if (!owner || !me) return { ok: false, why: "Not signed in." };
  if (!task?.id) return { ok: false, why: "There is no task to attach the workflow to." };
  if (task.step_id) return { ok: false, why: "This task is a step in another workflow, so it cannot hold one of its own." };
  if (F.runOfTask(task, await runCache.all())) return { ok: false, why: "This task already has a workflow." };
  const problems = F.problemsIn(steps);
  if (problems.length) return { ok: false, why: problems[0], problems };

  const now = nowLocal();
  const made = F.makeRun({
    id: crypto.randomUUID(), owner, ownerEmail: me, title: title || task.title,
    flowId: flowId ?? null, taskId: task.id, steps, now, ids: () => crypto.randomUUID(),
  });
  const ins = await sb.from("cascade_run").insert(F.rowOf(made.run, F.RUN_WRITTEN, F.INSTANTS.run));
  if (ins.error) return { ok: false, why: why(ins.error) };
  const st = await sb.from("cascade_step").insert(made.steps.map((s) => F.rowOf(s, STEP_SENT, F.INSTANTS.step)));
  if (st.error) {
    // TAKEN BACK WHOLE. A run with half its steps is worse than no run.
    await sb.from("cascade_run").delete().eq("id", made.run.id);
    return { ok: false, why: why(st.error) };
  }
  // The people he named are people he knows from now on, on this phone.
  for (const s of made.steps) if (s.doer_email) await people.touch(s.doer_email).catch(() => {});

  if (giveTo?.to) {
    const sent = await offers.send(task, giveTo.to, giveTo.name);
    await refresh().catch(() => {});
    if (!sent.ok) return { ok: false, why: sent.why, run: made.run };
    return { ok: true, run: made.run, given: true, queued: sent.queued };
  }
  const go = await sb.rpc("cascade_run_start", { p_run: made.run.id, p_offset: F.offsetOf(now) });
  if (go.error) return { ok: false, why: why(go.error), run: made.run };
  await refresh().catch(() => {});
  return { ok: true, run: made.run };
}

/** Start a run that was made waiting (given away, sent back, and now his own). */
export async function startWaiting(run) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const { error } = await sb.rpc("cascade_run_start", { p_run: run.id, p_offset: offset() });
  if (error) return { ok: false, why: why(error) };
  await refresh().catch(() => {});
  return { ok: true };
}

/**
 * CHANGE A RUN, his answer: the run owner only. `F.editPlan` says what may
 * change; the database's guard says it again for any client that gets it wrong.
 */
export async function editRun(run, after, title) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const before = F.stepsOf(run, await stepCache.all());
  const problems = F.problemsIn(after);
  if (problems.length) return { ok: false, why: problems[0], problems };
  const now = nowLocal();
  const plan = F.editPlan(before, after, { runId: run.id, now, ids: () => crypto.randomUUID() });
  if (plan.refused.length) {
    return { ok: false, why: `"${plan.refused[0].title}" has started, so it cannot be taken out. Close the workflow instead.` };
  }
  for (const s of plan.remove) {
    const { error } = await sb.from("cascade_step").delete().eq("id", s.id);
    if (error) return { ok: false, why: why(error) };
  }
  for (const s of plan.change) {
    const row = F.rowOf(s, ["pos", ...F.STEP_DEFINITION, "updated_at"], F.INSTANTS.step);
    delete row.key;
    const { error } = await sb.from("cascade_step").update(row).eq("id", s.id);
    if (error) return { ok: false, why: why(error) };
  }
  if (plan.add.length) {
    const { error } = await sb.from("cascade_step").insert(plan.add.map((s) => F.rowOf(s, STEP_SENT, F.INSTANTS.step)));
    if (error) return { ok: false, why: why(error) };
  }
  const name = String(title ?? "").trim();
  if (name && name !== run.title) {
    const { error } = await sb.from("cascade_run")
      .update(F.rowOf({ title: name, updated_at: now }, ["title", "updated_at"], F.INSTANTS.run)).eq("id", run.id);
    if (error) return { ok: false, why: why(error) };
  }
  for (const s of [...plan.change, ...plan.add]) if (s.doer_email) await people.touch(s.doer_email).catch(() => {});
  if (run.state === "running") {
    const { error } = await sb.rpc("cascade_run_settle", { p_run: run.id });
    if (error) return { ok: false, why: why(error) };
  }
  await refresh().catch(() => {});
  return { ok: true };
}

/** His answer: closing early cancels every open step, for everyone. */
export async function closeRun(run) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const { error } = await sb.rpc("cascade_run_close", { p_run: run.id, p_offset: offset() });
  if (error) return { ok: false, why: why(error) };
  // HIS TASK FOR IT CLOSES TOO, cancelled, so the run and its row agree.
  const t = (await tasks.all()).find((x) => x.id === run.task_id);
  const now = nowLocal();
  if (t && t.task_state === "ready") {
    await tasks.update(t.id, alarmCleared({ ...t, task_state: "cancelled", closed_at: now, updated_at: now }));
  }
  await refresh().catch(() => {});
  return { ok: true };
}

/** A run that has finished may be removed from the server and the screen. */
export async function deleteRun(run) {
  const sb = client();
  if (!sb) return { ok: false, why: "No Supabase project is configured." };
  const { error } = await sb.from("cascade_run").delete().eq("id", run.id);
  if (error) return { ok: false, why: why(error) };
  await refresh().catch(() => {});
  return { ok: true };
}

/** His answer: only the run owner may save a run as a template of his own. */
export async function saveRunAsFlow(run, title) {
  const steps = F.stepsOf(run, await stepCache.all());
  return await saveFlow({ id: null, title: title || run.title, steps: steps.map(F.definitionOf) });
}

/**
 * TAKE A STEP FROM SOMEBODY NEW. Taking it writes his card, so he is somebody
 * known from then on and his next step arrives on its own.
 */
export async function take(step) {
  await people.touch(step.owner_email);
  await collect(false);
  return { ok: true };
}

/** Never take a step from this address again. The block list hand-offs use. */
export async function refuseFrom(step) {
  const out = await people.blockEmail(step.owner_email);
  await collect(false);
  return out;
}

/**
 * Read the tables once per open, and again on the same three triggers the task
 * pull and the offer pull have. NOT AWAITED BY THE BOOT PATH (session 141).
 */
export function initFlows() {
  const sweep = () => { refresh().catch(() => {}); };
  sweep();
  window.addEventListener("online", sweep);
  window.addEventListener("cascade:signed-in", sweep);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") sweep();
  });
  setInterval(sweep, 60_000);
  window.addEventListener("cascade:tasks-written", () => { report().catch(() => {}); });
  // The hand-off pull is where a run given to somebody is seen accepted.
  window.addEventListener("cascade:offers-changed", () => { collect(false).catch(() => {}); });
}
