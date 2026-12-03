// Cascade — the workflow screens (session 164).
//
//   mountFlows    every workflow he owns, his templates, and steps from people
//                 he does not know yet
//   mountBuilder  one template or one run, step by step: make it, change it,
//                 start it, give it away, close it
//   heldStrip     the strip at the foot of the list, drawn only while a step
//                 from somebody new is waiting to be taken
//
// THE RULES ARE IN `flow.js` AND THE DATABASE; this file draws them. Every
// sentence that judges a workflow (`problemsIn`, `runLabel`, `waitWords`,
// `stepStateWord`) is written there, where a check can read it.
//
// ANY INPUT THAT CAN HOLD A CARET IS BUILT ONCE AND NEVER REDRAWN (sessions 99,
// 107, 110, 124). Typing in a step's title changes the model and the words that
// show that title elsewhere, in place. Only a PRESS (a chip, a select, a move,
// an add or a remove) rebuilds the step cards, and a press has already taken
// the caret away.

const v = new URL(import.meta.url).search;
const { el, button } = await import(`./mvp.paint.js${v}`);
const { nowLocal } = await import(`./mvp.clock.js${v}`);
const { partAConfig } = await import(`./config.js${v}`);
const { resolve } = await import(`./resolve.js${v}`);
const { tasks } = await import(`./store.select.js${v}`);
const { ask } = await import(`./mvp.dialog.js${v}`);
const F = await import(`./flow.js${v}`);
const B = await import(`./flow.bridge.js${v}`);
const people = await import(`./people.bridge.js${v}`);

const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MO = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `Fri 4 Dec, 5:00pm`, read in this phone's own clock. */
function fmtWhen(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const h = d.getHours(), m = d.getMinutes();
  const clock = `${h % 12 || 12}:${String(m).padStart(2, "0")}${h < 12 ? "am" : "pm"}`;
  return `${WD[d.getDay()]} ${d.getDate()} ${MO[d.getMonth()]}, ${clock}`;
}

/** A task from a typed line, read by the same engine every capture is. */
function taskFromLine(line) {
  return resolve({
    typed_line: line,
    chip_spans: [], type_chip_tap: null, significance_tap: null,
    duration_tap: null, firmness_tap: null, notes_text: "",
    bound_task_id: null, row_action: null,
    now: nowLocal(), new_id: crypto.randomUUID(), config: partAConfig, existing_tasks: [],
  }).task;
}

function section(root, name) {
  const wrap = el("div", "flow-section");
  wrap.appendChild(el("div", "flow-section-name", name));
  root.appendChild(wrap);
  return wrap;
}

// =================================================================== home

export function mountFlows(root, on) {
  let alive = true;

  async function draw() {
    if (!alive) return;
    const [flows, runs, steps] = await Promise.all([B.knownFlows(), B.knownRuns(), B.knownSteps()]);
    const me = B.myEmail();
    const now = nowLocal();
    root.innerHTML = "";

    const bar = el("div", "bar");
    bar.appendChild(button("act", "‹ Back", () => on.close()));
    root.appendChild(bar);
    const head = el("div", "head-block");
    const left = el("div", "");
    left.append(el("div", "kicker", "WORKFLOWS"), el("h1", "head-title", "Workflows"));
    head.appendChild(left);
    root.appendChild(head);

    // FROM SOMEBODY NEW (settled 2 Dec: automatic only from people already
    // known). Taking one makes them known, so this happens once per person.
    const held = B.held();
    if (held.length) {
      const s = section(root, "From someone new");
      for (const step of held) {
        const row = el("div", "given-row");
        row.appendChild(el("div", "given-title", step.title));
        row.appendChild(el("div", "given-who",
          `from ${on.labelFor(step.owner_email)} · in ${step.run_title}`
          + (step.due_at ? ` · due ${fmtWhen(step.due_at)}` : "")));
        const acts = el("div", "alarm-acts");
        acts.appendChild(button("act pill", "Take it", async () => {
          await B.take(step);
          on.say?.(`"${step.title}" is on your list.`);
          draw();
        }));
        acts.appendChild(button("act pill danger", "Never from them", async () => {
          const ok = await ask([`Block ${step.owner_email}? Nothing they send will reach you, and they are not told.`], "Block");
          if (!ok) return;
          const out = await B.refuseFrom(step);
          on.say?.(out?.ok === false ? out.why : `Blocked ${step.owner_email}.`);
          draw();
        }));
        row.appendChild(acts);
        s.appendChild(row);
      }
    }

    const live = runs.filter((r) => r.state === "running" || r.state === "waiting");
    if (live.length) {
      const s = section(root, "Running");
      for (const run of live) {
        const row = button("given-row received-row", "", () => on.openBuilder({ mode: "run", runId: run.id }));
        row.appendChild(el("div", "given-title", run.title));
        const said = F.runLabel({ id: run.task_id }, { runs, steps, me, labelFor: on.labelFor, now });
        if (said) row.appendChild(el("div", "given-who", said));
        s.appendChild(row);
      }
    }

    const t = section(root, "Templates");
    t.appendChild(button("act pill flow-new", "+ New template", () => on.openBuilder({ mode: "template" })));
    for (const flow of flows) {
      const row = el("div", "given-row");
      row.appendChild(el("div", "given-title", flow.title));
      const n = (flow.steps ?? []).length;
      row.appendChild(el("div", "given-who", n === 1 ? "1 step" : `${n} steps`));
      const acts = el("div", "alarm-acts");
      acts.appendChild(button("act pill", "Start", () => on.openBuilder({ mode: "start", flowId: flow.id })));
      acts.appendChild(button("act pill", "Edit", () => on.openBuilder({ mode: "template", flowId: flow.id })));
      acts.appendChild(button("act pill danger", "Delete", async () => {
        const ok = await ask([`Delete the template "${flow.title}"? Workflows already made from it are not touched.`], "Delete");
        if (!ok) return;
        const out = await B.deleteFlow(flow.id);
        on.say?.(out.ok ? `Deleted "${flow.title}".` : out.why);
        draw();
      }));
      row.appendChild(acts);
      t.appendChild(row);
    }

    const over = runs.filter((r) => r.state === "done" || r.state === "closed").slice(0, 20);
    if (over.length) {
      const s = section(root, "Finished");
      for (const run of over) {
        const row = el("div", "given-row");
        row.appendChild(button("alarm-title", run.title, () => on.openBuilder({ mode: "run", runId: run.id })));
        row.appendChild(el("div", "given-who",
          `${run.state === "done" ? "Done" : "Closed"}${run.closed_at ? ` · ${fmtWhen(run.closed_at)}` : ""}`));
        const acts = el("div", "alarm-acts");
        acts.appendChild(button("act pill danger", "Remove", async () => {
          const out = await B.deleteRun(run);
          on.say?.(out.ok ? `Removed "${run.title}".` : out.why);
          draw();
        }));
        row.appendChild(acts);
        s.appendChild(row);
      }
    }
  }

  draw();
  B.refresh().then((out) => { if (out && !out.ok) on.say?.(out.why); }).catch(() => {});
  const again = () => { draw().catch(() => {}); };
  window.addEventListener("cascade:flows-changed", again);
  return {
    unmount() {
      alive = false;
      window.removeEventListener("cascade:flows-changed", again);
    },
  };
}

// ================================================================ builder

const MODE_HEAD = {
  template: ["TEMPLATE", "A workflow to reuse"],
  start: ["NEW WORKFLOW", "Start a workflow"],
  run: ["WORKFLOW", "Workflow"],
};

export function mountBuilder(root, on) {
  const mode = on.mode;
  let steps = [];
  let flowId = on.flowId ?? null;
  let runRec = null;
  let taskRec = null;
  let giveMode = "me";
  let busy = false;
  let contactCards = [];
  // Words that show a step's title somewhere other than its own box, updated in
  // place as it is typed. Keyed by step key.
  let labels = new Map();
  // Selects whose options depend on another step's answers, rebuilt in place
  // when those answers change. A select holds no caret.
  let rebuilders = [];

  const finished = () => runRec && (runRec.state === "done" || runRec.state === "closed");
  const locked = (s) => mode === "run" && (finished() || (s.state && s.state !== "waiting"));

  // ------------------------------------------------------------- skeleton

  root.innerHTML = "";
  const bar = el("div", "bar");
  bar.appendChild(button("act", "‹ Back", () => on.close()));
  const head = el("div", "head-block");
  const left = el("div", "");
  const kicker = el("div", "kicker", MODE_HEAD[mode][0]);
  const h1 = el("h1", "head-title", MODE_HEAD[mode][1]);
  left.append(kicker, h1);
  head.appendChild(left);

  const status = el("div", "flow-status");
  const titleLabel = el("div", "flow-label", "");
  const titleBox = el("input", "flow-title");
  titleBox.type = "text";
  const pickRow = el("div", "flow-pick");
  const ownerRow = el("div", "flow-owner");
  const giveBox = el("input", "flow-give");
  giveBox.type = "email";
  giveBox.placeholder = "their email";
  giveBox.setAttribute("list", "flow-people");
  const peopleList = el("datalist", "");
  peopleList.id = "flow-people";
  const cards = el("div", "flow-cards");
  const addBtn = button("act pill flow-add", "+ Add a step", () => {
    steps.push(F.blankStep(F.nextKey(steps)));
    drawCards();
  });
  const problemsBox = el("div", "flow-problems");
  const acts = el("div", "alarm-acts flow-acts");

  root.append(bar, head, status, titleLabel, titleBox, pickRow, ownerRow, cards, addBtn, problemsBox, acts, peopleList);

  titleBox.addEventListener("input", () => paintProblems());
  giveBox.addEventListener("input", () => paintProblems());

  // ------------------------------------------------------------ problems

  function problems() {
    const out = F.problemsIn(steps);
    const name = titleBox.value.trim();
    if (mode === "template" && !name) out.unshift("The template needs a name.");
    if (mode === "start" && !taskRec && !name) out.unshift("Type the task this workflow is for.");
    if (mode === "start" && giveMode === "other" && !/^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(giveBox.value.trim())) {
      out.unshift("Type the email of the person who will own it.");
    }
    return out;
  }

  function paintProblems() {
    const list = problems();
    problemsBox.innerHTML = "";
    for (const p of list) problemsBox.appendChild(el("div", "flow-problem", p));
    const save = acts.querySelector("[data-save]");
    if (save) save.disabled = Boolean(list.length) || busy;
  }

  function refreshLabels(step) {
    for (const node of labels.get(step.key) ?? []) node.textContent = nameOf(step);
    for (const r of rebuilders) r();
  }

  const nameOf = (s) => s.title || `Step ${steps.indexOf(s) + 1}`;

  // --------------------------------------------------------------- cards

  function drawCards() {
    labels = new Map();
    rebuilders = [];
    cards.innerHTML = "";
    steps.forEach((s, i) => cards.appendChild(cardOf(s, i)));
    addBtn.style.display = finished() ? "none" : "";
    paintProblems();
  }

  function label(step, node) {
    if (!labels.has(step.key)) labels.set(step.key, []);
    labels.get(step.key).push(node);
    return node;
  }

  function numberBox(value, onChange, disabled) {
    const n = el("input", "num flow-num");
    n.type = "number";
    n.min = "0";
    n.inputMode = "numeric";
    n.value = String(value ?? 0);
    n.disabled = Boolean(disabled);
    // `change`, not `input` (session 124): a repaint per digit rebuilt the
    // field under the caret.
    n.addEventListener("change", () => onChange(Math.max(0, Math.trunc(Number(n.value) || 0))));
    return n;
  }

  function unitSelect(unit, onChange, disabled) {
    const sel = el("select", "flow-select");
    for (const u of ["minutes", "hours", "days"]) {
      const o = el("option", "", u);
      o.value = u;
      if (u === unit) o.selected = true;
      sel.appendChild(o);
    }
    sel.disabled = Boolean(disabled);
    sel.addEventListener("change", () => onChange(sel.value));
    return sel;
  }

  function cardOf(s, i) {
    const lock = locked(s);
    const all = finished();
    const card = el("div", "alarm-item flow-card" + (lock ? " flow-locked" : ""));

    // ---- the head: number, state, and the three moves
    const top = el("div", "flow-card-top");
    top.appendChild(el("span", "flow-step-no", `Step ${i + 1}`));
    if (mode === "run" && s.state) {
      const word = F.stepStateWord(s, nowLocal());
      top.appendChild(el("span", "flow-state flow-state-" + s.state, word));
    }
    if (!lock && !all) {
      const moves = el("span", "flow-moves");
      if (i > 0) moves.appendChild(button("act", "↑", () => { [steps[i - 1], steps[i]] = [steps[i], steps[i - 1]]; drawCards(); }));
      if (i < steps.length - 1) moves.appendChild(button("act", "↓", () => { [steps[i + 1], steps[i]] = [steps[i], steps[i + 1]]; drawCards(); }));
      moves.appendChild(button("act danger", "✕", () => {
        const key = s.key;
        steps.splice(i, 1);
        for (const y of steps) y.waits = (y.waits ?? []).filter((w) => w.step !== key);
        drawCards();
      }));
      top.appendChild(moves);
    }
    card.appendChild(top);

    // ---- title and who
    const title = el("input", "flow-step-title");
    title.type = "text";
    title.placeholder = "What is done in this step";
    title.value = s.title ?? "";
    title.disabled = all;
    title.addEventListener("input", () => { s.title = title.value; refreshLabels(s); paintProblems(); });
    card.appendChild(title);

    const whoRow = el("div", "flow-row");
    whoRow.appendChild(el("span", "flow-k", "Who"));
    const who = el("input", "flow-who");
    who.type = "email";
    who.placeholder = "blank = whoever owns the workflow";
    who.setAttribute("list", "flow-people");
    who.value = s.doer_email ?? "";
    who.disabled = all;
    who.addEventListener("input", () => { s.doer_email = who.value; paintProblems(); });
    whoRow.appendChild(who);
    card.appendChild(whoRow);

    if (mode === "run" && (s.due_at || s.done_at)) {
      const facts = [];
      if (s.due_at && s.state !== "done") facts.push(`due ${fmtWhen(s.due_at)}`);
      if (s.done_at) facts.push(`finished ${fmtWhen(s.done_at)}${s.done_by ? ` by ${on.labelFor(s.done_by)}` : ""}`);
      card.appendChild(el("div", "alarm-note", facts.join(" · ")));
    }

    if (lock) {
      // STARTED OR FINISHED: what it waited on is history. Read back as words.
      if ((s.waits ?? []).length) {
        card.appendChild(el("div", "alarm-note",
          "Started after " + s.waits.map((w) => F.waitWords(w, steps)).join(", ")));
      }
      if (s.question) card.appendChild(el("div", "alarm-note", `Asks: ${s.question} (${(s.answers ?? []).join(", ")})`));
      return card;
    }

    // ---- starts after
    const afterRow = el("div", "flow-row flow-after");
    afterRow.appendChild(el("span", "flow-k", "Starts after"));
    const chips = el("div", "taps flow-chips");
    const others = steps.filter((x) => x !== s);
    if (!others.length) chips.appendChild(el("span", "quiet", "nothing: it starts first"));
    for (const x of others) {
      const on_ = (s.waits ?? []).some((w) => w.step === x.key);
      const chip = button("chip" + (on_ ? " on" : ""), "", () => {
        if (on_) s.waits = s.waits.filter((w) => w.step !== x.key);
        else s.waits = [...(s.waits ?? []), { step: x.key, on: "done" }];
        if (s.need > s.waits.length) s.need = 0;
        drawCards();
      });
      chip.appendChild(label(x, el("span", "", nameOf(x))));
      chips.appendChild(chip);
    }
    afterRow.appendChild(chips);
    card.appendChild(afterRow);

    for (const w of s.waits ?? []) {
      const x = steps.find((y) => y.key === w.step);
      if (!x) continue;
      const row = el("div", "flow-row flow-wait");
      row.appendChild(label(x, el("span", "flow-k", nameOf(x))));
      const sel = el("select", "flow-select");
      const fill = () => {
        const cur = `${w.on}|${w.answer ?? ""}`;
        sel.innerHTML = "";
        const opts = [["done|", "is done"]];
        if (x.question) for (const a of x.answers ?? []) opts.push([`done|${a}`, `is answered ${a}`]);
        if (x.due_base !== "none") opts.push(["overdue|", "is overdue"]);
        if (x.loop_answer) opts.push(["exhausted|", "reaches its limit"]);
        for (const [val, txt] of opts) {
          const o = el("option", "", txt);
          o.value = val;
          if (val === cur) o.selected = true;
          sel.appendChild(o);
        }
      };
      fill();
      rebuilders.push(fill);
      sel.addEventListener("change", () => {
        const [onWhat, answer] = sel.value.split("|");
        w.on = onWhat;
        if (answer) w.answer = answer; else delete w.answer;
        paintProblems();
      });
      row.appendChild(sel);
      card.appendChild(row);
    }

    if ((s.waits ?? []).length > 1) {
      const n = s.waits.length;
      const needRow = el("div", "flow-row");
      needRow.appendChild(el("span", "flow-k", "Needs"));
      const sel = el("select", "flow-select");
      const opts = [[0, `all ${n}`]];
      for (let k = 1; k < n; k++) opts.push([k, k === 1 ? "any one" : `any ${k}`]);
      for (const [val, txt] of opts) {
        const o = el("option", "", txt);
        o.value = String(val);
        if (Number(s.need || 0) === val) o.selected = true;
        sel.appendChild(o);
      }
      sel.addEventListener("change", () => { s.need = Number(sel.value); drawCards(); });
      needRow.appendChild(sel);
      if (s.need > 0 && s.need < n) {
        const lab = el("label", "flow-check");
        const box = el("input", "");
        box.type = "checkbox";
        box.checked = Boolean(s.cancel_rest);
        box.addEventListener("change", () => { s.cancel_rest = box.checked; });
        lab.append(box, el("span", "", " cancel the others when enough are done"));
        needRow.appendChild(lab);
      }
      card.appendChild(needRow);
    }

    // ---- the question, its answers, and going back
    const qRow = el("div", "flow-row");
    qRow.appendChild(el("span", "flow-k", "Question"));
    const q = el("input", "flow-q");
    q.type = "text";
    q.placeholder = "optional, e.g. QC pass?";
    q.value = s.question ?? "";
    qRow.appendChild(q);
    card.appendChild(qRow);

    const qMore = el("div", "flow-qmore");
    const aRow = el("div", "flow-row");
    aRow.appendChild(el("span", "flow-k", "Answers"));
    const a = el("input", "flow-a");
    a.type = "text";
    a.placeholder = "Yes, No";
    a.value = (s.answers ?? []).join(", ");
    aRow.appendChild(a);
    qMore.appendChild(aRow);

    const loopRow = el("div", "flow-row");
    loopRow.appendChild(el("span", "flow-k", "Go back on"));
    const loopSel = el("select", "flow-select");
    const fillLoop = () => {
      loopSel.innerHTML = "";
      const none = el("option", "", "never");
      none.value = "";
      loopSel.appendChild(none);
      for (const ans of s.answers ?? []) {
        const o = el("option", "", ans);
        o.value = ans;
        if (ans === s.loop_answer) o.selected = true;
        loopSel.appendChild(o);
      }
    };
    fillLoop();
    rebuilders.push(fillLoop);
    const times = numberBox(s.loop_limit || 0, (n) => { s.loop_limit = n; paintProblems(); });
    const timesWrap = el("span", "flow-times");
    timesWrap.append(el("span", "", "at most "), times, el("span", "", " times"));
    const loopHint = el("div", "alarm-note",
      "Make the step it goes back to start after this one's answer, and make one step start when this reaches its limit.");
    const showLoop = () => {
      timesWrap.style.display = s.loop_answer ? "" : "none";
      loopHint.style.display = s.loop_answer ? "" : "none";
    };
    loopSel.addEventListener("change", () => {
      s.loop_answer = loopSel.value;
      if (s.loop_answer && !s.loop_limit) { s.loop_limit = 2; times.value = "2"; }
      showLoop();
      for (const r of rebuilders) r();
      paintProblems();
    });
    loopRow.append(loopSel, timesWrap);
    qMore.append(loopRow, loopHint);
    card.appendChild(qMore);

    const showQ = () => { qMore.style.display = s.question ? "" : "none"; };
    q.addEventListener("input", () => {
      s.question = q.value;
      if (s.question.trim() && !(s.answers ?? []).length) { s.answers = ["Yes", "No"]; a.value = "Yes, No"; }
      showQ();
      for (const r of rebuilders) r();
      paintProblems();
    });
    a.addEventListener("input", () => {
      s.answers = F.answersFrom(a.value);
      if (s.loop_answer && !s.answers.includes(s.loop_answer)) s.loop_answer = "";
      showLoop();
      for (const r of rebuilders) r();
      paintProblems();
    });
    showQ();
    showLoop();

    // ---- dates
    const dueRow = el("div", "flow-row");
    dueRow.appendChild(el("span", "flow-k", "Due"));
    const base = el("select", "flow-select");
    for (const [val, txt] of [["none", "by the end of the day it arrives"], ["start", "after the workflow starts"], ["open", "after this step starts"]]) {
      const o = el("option", "", txt);
      o.value = val;
      if ((s.due_base || "none") === val) o.selected = true;
      base.appendChild(o);
    }
    const split = F.splitMinutes(s.due_min);
    let dueN = split.n, dueU = split.unit;
    const dueNum = numberBox(dueN, (n) => { dueN = n; s.due_min = n * F.UNIT_MIN[dueU]; });
    const dueUnit = unitSelect(dueU, (u) => { dueU = u; s.due_min = dueN * F.UNIT_MIN[u]; });
    const showDue = () => {
      dueNum.style.display = s.due_base === "none" ? "none" : "";
      dueUnit.style.display = s.due_base === "none" ? "none" : "";
    };
    base.addEventListener("change", () => {
      s.due_base = base.value;
      if (s.due_base === "none") s.due_min = 0;
      else s.due_min = dueN * F.UNIT_MIN[dueU];
      showDue();
      for (const r of rebuilders) r();
      paintProblems();
    });
    showDue();
    dueRow.append(dueNum, dueUnit, base);
    card.appendChild(dueRow);

    const delayRow = el("div", "flow-row");
    delayRow.appendChild(el("span", "flow-k", "Wait first"));
    const dsplit = F.splitMinutes(s.delay_min);
    let dN = dsplit.n, dU = dsplit.unit;
    delayRow.append(
      numberBox(dN, (n) => { dN = n; s.delay_min = n * F.UNIT_MIN[dU]; }),
      unitSelect(dU, (u) => { dU = u; s.delay_min = dN * F.UNIT_MIN[u]; }),
      el("span", "quiet", " before it starts"),
    );
    card.appendChild(delayRow);
    return card;
  }

  // -------------------------------------------------------------- actions

  function drawActs() {
    acts.innerHTML = "";
    const say = (text) => on.say?.(text);
    const run = async (fn) => {
      if (busy) return;
      busy = true;
      paintProblems();
      try { await fn(); } finally { busy = false; paintProblems(); }
    };

    if (mode === "template") {
      const save = button("act pill go", "Save template", () => run(async () => {
        const out = await B.saveFlow({ id: flowId, title: titleBox.value, steps });
        if (!out.ok) { say(out.why); return; }
        say(`Saved "${out.flow.title}".`);
        on.close();
      }));
      save.dataset.save = "1";
      acts.appendChild(save);
      return;
    }

    if (mode === "start") {
      const save = button("act pill go", "Start the workflow", () => run(async () => {
        let task = taskRec;
        if (!task) {
          task = taskFromLine(titleBox.value.trim());
          if (!task.title) { say("Type the task this workflow is for."); return; }
          await tasks.add(task);
        }
        const giveTo = giveMode === "other" ? { to: giveBox.value.trim() } : null;
        const out = await B.startRun({ task, steps, title: task.title, flowId, giveTo });
        if (!out.ok) {
          say(taskRec ? out.why : `"${task.title}" is on your list, but the workflow did not start: ${out.why}`);
          return;
        }
        say(out.given
          ? (out.queued
            ? `Waiting for a signal to send it to ${giveTo.to}. It starts when they accept.`
            : `Sent to ${giveTo.to}. It starts when they accept.`)
          : `Started "${task.title}".`);
        on.close();
      }));
      save.dataset.save = "1";
      acts.appendChild(save);
      return;
    }

    // RUN
    if (!runRec) return;
    if (!finished()) {
      const save = button("act pill go", "Save changes", () => run(async () => {
        const out = await B.editRun(runRec, steps, titleBox.value);
        say(out.ok ? "Saved. The workflow moves on from here." : out.why);
        if (out.ok) await load();
      }));
      save.dataset.save = "1";
      acts.appendChild(save);
      if (runRec.state === "waiting") {
        acts.appendChild(button("act pill", "Start it now", () => run(async () => {
          const out = await B.startWaiting(runRec);
          say(out.ok ? "Started." : out.why);
          if (out.ok) await load();
        })));
      }
    }
    acts.appendChild(button("act pill", "Save as a template", () => run(async () => {
      const out = await B.saveRunAsFlow(runRec, titleBox.value.trim() || runRec.title);
      say(out.ok ? `Saved as the template "${out.flow.title}".` : out.why);
    })));
    if (!finished()) {
      acts.appendChild(button("act pill danger", "Close the workflow", () => run(async () => {
        const open = F.openCount(runRec, await B.knownSteps());
        const ok = await ask([
          `Close "${runRec.title}"?`,
          open ? `${open === 1 ? "1 step that has not finished is" : `${open} steps that have not finished are`} cancelled for everyone.` : "",
        ], "Close it");
        if (!ok) return;
        const out = await B.closeRun(runRec);
        say(out.ok ? `Closed "${runRec.title}".` : out.why);
        if (out.ok) on.close();
      })));
    }
  }

  // ------------------------------------------------------------- loading

  async function load() {
    const [flows, runs, all] = await Promise.all([B.knownFlows(), B.knownRuns(), B.knownSteps()]);
    contactCards = await people.contacts().catch(() => []);
    peopleList.innerHTML = "";
    for (const c of contactCards) {
      const o = el("option", "");
      o.value = c.email;
      if (c.name) o.label = c.name;
      peopleList.appendChild(o);
    }

    if (mode === "template") {
      const flow = flows.find((f) => f.id === flowId);
      h1.textContent = flow ? flow.title : "New template";
      titleLabel.textContent = "Name";
      titleBox.placeholder = "e.g. Order dispatch";
      titleBox.value = flow?.title ?? "";
      steps = (flow?.steps ?? []).map((s) => ({ ...F.definitionOf(s) }));
      if (!steps.length) steps = [F.blankStep("s1")];
    } else if (mode === "start") {
      taskRec = on.taskId ? (await tasks.all()).find((t) => t.id === on.taskId) ?? null : null;
      titleLabel.textContent = taskRec ? "For the task" : "The task it is for, typed as you would any task";
      titleBox.placeholder = "e.g. Prompt order 42 by friday";
      titleBox.value = taskRec ? taskRec.title : "";
      titleBox.disabled = Boolean(taskRec);
      const flow = flows.find((f) => f.id === flowId);
      steps = (flow?.steps ?? []).map((s) => ({ ...F.definitionOf(s) }));
      if (!steps.length) steps = [F.blankStep("s1")];
      drawPick(flows);
      drawOwner();
    } else {
      runRec = runs.find((r) => r.id === on.runId) ?? null;
      if (!runRec) {
        status.textContent = "This workflow is not on this phone. Pull down on the list to refresh.";
        return;
      }
      h1.textContent = runRec.title;
      titleLabel.textContent = "Title";
      titleBox.value = runRec.title;
      titleBox.disabled = finished();
      steps = F.stepsOf(runRec, all).map((s) => ({ ...s, waits: (s.waits ?? []).map((w) => ({ ...w })) }));
      const said = F.runLabel({ id: runRec.task_id }, { runs, steps: all, me: B.myEmail(), labelFor: on.labelFor, now: nowLocal() });
      status.textContent = runRec.state === "done" ? "Done. Every step is finished."
        : runRec.state === "closed" ? "Closed early. Its open steps were cancelled."
        : said;
    }
    drawCards();
    drawActs();
  }

  /** Start from one of his templates, or build it here. */
  function drawPick(flows) {
    pickRow.innerHTML = "";
    if (!flows.length) return;
    pickRow.appendChild(el("span", "flow-k", "Copy steps from"));
    const chips = el("div", "taps flow-chips");
    for (const f of flows) {
      chips.appendChild(button("chip" + (f.id === flowId ? " on" : ""), f.title, () => {
        flowId = f.id;
        steps = (f.steps ?? []).map((s) => ({ ...F.definitionOf(s) }));
        drawPick(flows);
        drawCards();
      }));
    }
    pickRow.appendChild(chips);
  }

  /** His answer: the main task may go to someone else, and needs their Accept. */
  function drawOwner() {
    ownerRow.innerHTML = "";
    ownerRow.appendChild(el("span", "flow-k", "Owner"));
    const chips = el("div", "taps flow-chips");
    chips.appendChild(button("chip" + (giveMode === "me" ? " on" : ""), "Me", () => { giveMode = "me"; drawOwner(); paintProblems(); }));
    chips.appendChild(button("chip" + (giveMode === "other" ? " on" : ""), "Someone else", () => { giveMode = "other"; drawOwner(); paintProblems(); }));
    ownerRow.appendChild(chips);
    // The box is built once, above, and only shown or hidden here.
    ownerRow.appendChild(giveBox);
    giveBox.style.display = giveMode === "other" ? "" : "none";
    if (giveMode === "other") {
      ownerRow.appendChild(el("div", "alarm-note",
        "They get it like any hand-off. It starts when they accept, and they can change or close it after that."));
    }
  }

  load();
  const again = () => {
    // A pull while he is building would throw away what he typed. Only the run
    // screen follows the server, and only its states and words.
    if (mode !== "run" || !runRec) return;
    B.knownRuns().then((runs) => {
      const fresh = runs.find((r) => r.id === runRec.id);
      if (!fresh) return;
      const moved = fresh.state !== runRec.state;
      runRec = fresh;
      if (moved) load();
    }).catch(() => {});
  };
  window.addEventListener("cascade:flows-changed", again);
  return {
    unmount() { window.removeEventListener("cascade:flows-changed", again); },
  };
}

// ============================================================= the strip

/**
 * STEPS FROM SOMEBODY NEW, AT THE FOOT OF THE LIST, and only while there are
 * any. The same rule as the Received strip (session 159): a permanent strip
 * for a thing that happens rarely is height taken off the 70% floor every day.
 */
export function heldStrip(root, on) {
  function draw() {
    const held = B.held();
    root.innerHTML = "";
    root.style.display = held.length ? "" : "none";
    if (!held.length) return;
    const b = button("received", "", () => on.open());
    b.appendChild(el("span", "received-dot", String(held.length)));
    b.appendChild(el("span", "received-text",
      held.length === 1 ? "1 workflow step from someone new" : `${held.length} workflow steps from someone new`));
    b.appendChild(el("span", "received-who",
      [...new Set(held.map((s) => on.labelFor(s.owner_email)))].slice(0, 2).join(", ")));
    root.appendChild(b);
  }
  draw();
  const again = () => draw();
  window.addEventListener("cascade:flows-changed", again);
  return {
    draw,
    unmount() { window.removeEventListener("cascade:flows-changed", again); },
  };
}
