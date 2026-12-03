// Cascade Part A — the app, booted and routed.
//
// The same three ways in as `boot.js`: no project runs local, a reset link opens
// the gate whatever the session says, and otherwise a session runs the app.
//
// TWO LAYOUTS, ONE SET OF SCREENS. A phone shows one screen at a time and
// navigates between them. A wide window shows the list and the capture panel at
// once, side by side, and there is nothing to navigate to — which is the whole
// difference between the two, and it lives here rather than inside a screen.
// Neither screen knows which layout it is in.
//
// Every mount returns a handle now, and this file calls `unmount()` before it
// mounts anything else. That is not tidiness. A screen's `window` listeners
// outlived the screen: emptying `#screen` took the list out of the document and
// left its closure listening, so the next sync event redrew the list over the
// top of whatever had replaced it. Typing a task and being thrown back to the
// list mid-word is what that produced.

const v = new URL(import.meta.url).search;
const { configured } = await import(`./env.js${v}`);
const { account, recoveryInUrl } = await import(`./auth.js${v}`);
const { mountGate } = await import(`./gate.js${v}`);
// Handed to the hand-off screen, whose correction goes through `resolve()`.
const { partAConfig } = await import(`./config.js${v}`);

const app = document.getElementById("app");
const rail = document.getElementById("rail");
const capture = document.getElementById("capture");
const screen = document.getElementById("screen");
const aside = document.getElementById("aside");
const gateEl = document.getElementById("gate");

/**
 * TWO numbers, and each is stated in one stylesheet and here.
 *
 * `ROOMY` (940) is where the capture box moves above the list instead of being a
 * screen you navigate to. `WIDE` (1180) is where the rail and the detail panel
 * appear, because those need a first and a third column. CSS cannot decide
 * whether a row press navigates, loads a box, or selects into a panel, so the
 * numbers live in both places and must agree: `mvp.wide.css` holds 940 and
 * `mvp.web.css` holds 1180.
 */
const ROOMY = window.matchMedia("(min-width: 940px)");
const WIDE = window.matchMedia("(min-width: 1180px)");

let started = false;
let here = null;      // what is in `#screen`
let panel = null;     // the capture box, in `#capture` on wide
let bar = null;       // the left rail, wide only
let detail = null;    // the selected task, in `#aside`, wide only
let picked = null;    // the task id the detail panel is showing
let route = "list";   // where a narrow layout would be
// A word the next list mount should say. An add on the narrow layout now
// returns to the list (session 125), and the toast it drew belonged to the
// screen it just left — so the message travels rather than the screen staying
// open to hold it. The undo entry outlives both either way.
let pending = null;

async function put(into, mod, name, args) {
  if (into === screen) { here?.unmount?.(); here = null; }
  into.innerHTML = "";
  into.dataset.screen = name;
  const handle = mod(into, args);
  if (into === screen) here = handle;
  return handle;
}

/**
 * THE PHONE'S OWN BACK, and it is the only back that is always in reach.
 *
 * A drawn Back button lives at the top of a screen, which is the one place a
 * thumb cannot get to on a tall phone, and it scrolls away the moment a screen
 * is longer than the window. The system gesture has neither problem: it is the
 * same swipe on every app on the phone, it works from anywhere on the screen,
 * and it is what a person already reaches for.
 *
 * The list is the base state and every navigation away pushes one entry, so a
 * back from the list has nothing left and Android closes the app, which is the
 * right answer there. The drawn Back stays as well: two ways out is not two
 * controls disagreeing, because both do the same single thing.
 */
function mark(name, push) {
  const state = { screen: name };
  if (push) history.pushState(state, "");
  else history.replaceState(state, "");
}

window.addEventListener("popstate", (e) => {
  // Whatever the phone went back to. An unknown state is the list, because an
  // entry this app did not write is one it cannot restore.
  //
  // `push: false` AND THAT IS THE WHOLE OF SESSION 129'S BACK-BUTTON DEFECT.
  // A back gesture from the editor landed here with `screen: "alarms"`, and
  // `showAlarms()` pushed a FRESH entry every time — so going back put the
  // alarms screen on top of itself and the next back popped straight into the
  // same place again. From screen 4 the back gesture became a loop with no way
  // out but killing the app. Restoring a screen is not navigating to it.
  const name = e.state?.screen ?? "list";
  if (name === "account") { showAccount(false); return; }
  if (name === "alarms") { showAlarms(false); return; }
  if (name === "received") { showReceived(false); return; }
  if (name === "given") { showGiven(false); return; }
  if (name === "flows") { showFlows(false); return; }
  // NOT the builder, for the reason the offer screen is not restored: it is
  // mounted around one template or one run, and the history entry carries only
  // a name. A back onto it lands on the Workflows screen it was opened from.
  if (name === "builder") { showFlows(false); return; }
  // NOT `offer`. That screen is mounted around ONE offer handed to it, and the
  // history entry carries only a name — there is nothing in it to find the
  // offer again with, and an offer that has since been answered is not there
  // to find. A back onto it lands on the list of them instead, which is the
  // screen it was opened from and the one that can still say something true.
  if (name === "offer") { showReceived(false); return; }
  showList();
});

/**
 * THE ANDROID SHELL ASKS THIS BEFORE IT DOES ANYTHING WITH A BACK GESTURE.
 *
 * `popstate` is enough in a browser. Inside a WebView the gesture reaches the
 * activity first, and what happens there is the shell's default rather than a
 * decision this app made: history entries added with `pushState` are same-page,
 * and whether the WebView counts them as somewhere to go back to varies. That is
 * a thing to be told rather than guessed at, so `MainActivity` calls this and
 * acts on the answer.
 *
 * Returns true when the app handled it, and the gesture stops there. False means
 * there is nothing left to go back to and Android should close the app, which is
 * the right answer on the list.
 */
window.__cascadeBack = () => {
  // A dialog first: it is the nearest thing on the screen and the thing a back
  // gesture is most likely aimed at.
  const dialog = document.querySelector("[data-dialog] [data-cancel]");
  if (dialog) { dialog.click(); return true; }
  if (route === "list") return false;
  history.back();
  return true;
};

/**
 * A SCREEN THAT CANNOT LOAD SAYS SO (session 142, his report: "in airplane mode
 * Add task, some tasks and the Alarms tab do nothing").
 *
 * Every screen but the list arrives through a dynamic `import()`, which is a
 * network fetch the first time. The service worker pre-caches all of them now,
 * so this should never fire. It exists because of WHAT HAPPENED WHEN IT DID:
 * the import rejected inside a click handler, the rejection went nowhere, and
 * the button did nothing at all — not an error, not a message, nothing. A
 * control that swallows a press reads as a broken app, and the app knew.
 *
 * So the import is wrapped, once, here. A failure is drawn on the screen the
 * person is already looking at.
 */
async function load(path, name) {
  try {
    return await import(`./${path}${v}`);
  } catch (e) {
    console.warn(`screen: ${path} did not load —`, e?.message ?? e);
    const line = document.createElement("div");
    line.className = "screen-failed";
    line.setAttribute("role", "alert");
    line.textContent =
      `${name} could not open. Its file is not on this phone yet and there is no `
      + `connection. Open it once with signal and it is kept.`;
    line.addEventListener("click", () => line.remove());
    (document.getElementById("screen") ?? document.body).prepend(line);
    return null;
  }
}

async function showList() {
  const m = await load("mvp.list.js", "The list");
  if (!m) return;
  const { mountList } = m;
  route = "list";
  mark("list", false);
  const list = await put(screen, mountList, "list", {
    openEdit: openTask,
    openAccount: () => showAccount(),
    openAlarms: () => showAlarms(),
    openReceived: () => showReceived(),
    openFlows: () => showFlows(),
    onTasks: (tasks) => { bar?.setTasks(tasks); detail?.draw(); },
    onGo: null,
  });
  if (pending) { list?.say?.(pending); pending = null; }
  if (ROOMY.matches) await openPanel(null, { keepFocus: true });
  if (WIDE.matches) await wideFrame();
}

/**
 * The three panes. The rail and the detail panel exist only here: a phone has one
 * screen's worth of room and both of them are things you look at while doing
 * something else, which is what a second and third column are for.
 */
async function wideFrame() {
  const [railMod, detailMod] = await Promise.all([
    load("mvp.rail.js", "The side rail"),
    load("mvp.detail.js", "The detail panel"),
  ]);
  if (!railMod || !detailMod) return;
  const { mountRail } = railMod;
  const { mountDetail } = detailMod;
  if (!bar) {
    bar = mountRail(rail, {
      tab: () => here?.state?.().tab,
      slot: () => here?.state?.().slot,
      go: (tab, slot) => here?.go?.(tab, slot),
      capture: () => openPanel(null),
      openAccount: () => showAccount(),
      email: () => whoEmail,
      say: (text) => here?.say?.(text),
    });
  }
  if (!detail) {
    detail = mountDetail(aside, {
      task: () => (picked ? here?.cardFor?.(picked) : null),
      act: (what, index) => here?.act?.(picked, what, index),
      edit: (id) => openPanel(id),
      close: () => { picked = null; detail.draw(); },
      say: (text) => here?.say?.(text),
    });
  }
  bar.setTasks(here?.tasks?.() ?? []);
  detail.draw();
}

/**
 * Tapping a row. On a phone it is a navigation. In the wide layout it SELECTS:
 * the detail panel on the right fills, the list keeps its scroll and its tab, and
 * the capture box above it is left alone — because a row press is "show me this"
 * and the box is for the thing you have not written down yet. `Edit` in the detail
 * panel is what puts the words back in the box.
 */
async function openTask(taskId) {
  // Three columns: a press SELECTS, and the detail panel on the right fills.
  if (WIDE.matches) { picked = taskId; detail?.draw(); return; }
  // Two columns and no detail panel: a press loads the box above the list, which
  // is the only place the task can be shown at that width.
  if (ROOMY.matches) return openPanel(taskId);
  const m = await load("mvp.edit.js", "The capture screen");
  if (!m) return;
  const { mountEdit } = m;
  route = "edit";
  mark("edit", true);
  // `onBack` unwinds through the phone's own history rather than jumping to the
  // list, so the drawn button and the gesture cannot end up one entry apart.
  await put(screen, mountEdit, "edit", {
    taskId,
    // The message an add wants to leave behind travels with the back.
    onBack: (msg) => { pending = msg || null; history.back(); },
  });
}

/**
 * `keepFocus` is the difference between the box being drawn because the page was
 * and being asked for. The first must not take the caret: a page that loads with
 * the cursor in a text box steals the first keystroke.
 */
async function openPanel(taskId, { keepFocus = false } = {}) {
  const m = await load("mvp.edit.js", "The capture box");
  if (!m) return null;
  const { mountEdit } = m;
  if (panel) { if (!keepFocus) panel.load(taskId); return panel; }
  capture.dataset.screen = "edit";
  capture.innerHTML = "";
  panel = mountEdit(capture, { taskId, onBack: null, inPanel: true });
  return panel;
}

function closeWide() {
  panel?.unmount?.(); panel = null; capture.innerHTML = "";
  bar?.unmount?.(); bar = null; rail.innerHTML = "";
  detail?.unmount?.(); detail = null; aside.innerHTML = "";
  picked = null;
}

/**
 * Screen 4. It takes the whole window in both layouts, for the same reason the
 * account does: it is a place you go to settle something, not a thing you work
 * beside, and every control on it changes a task the list is showing.
 */
async function showAlarms(push = true) {
  const m = await load("mvp.alarms.js", "The alarms screen");
  if (!m) return;
  const { mountAlarms } = m;
  route = "alarms";
  mark("alarms", push);
  closeWide();
  await put(screen, mountAlarms, "alarms", {
    onBack: () => history.back(),
    // Straight to the editor, pushed over this screen, so a back from there
    // lands on the alarms again rather than on the list.
    openEdit: (id) => openTask(id),
  });
}

/**
 * SCREEN 5 AND SCREEN 6: what has been sent to him, and one offer in full
 * (session 161).
 *
 * Whole-window, like the alarms and the account, and for the same reason: a
 * place you go to settle something rather than a thing you work beside. Every
 * press on them changes which list a task is on.
 *
 * `labelFor` is handed in rather than looked up inside the screens, so his word
 * for an address is read in one place. `contact.js` owns the rule; these are
 * given its answer.
 */
async function offerScreens() {
  return await load("mvp.offers.js", "The hand-off screens");
}

/** His word for an address, or the address. Kept warm here. */
let nameCards = [];
const labelForEmail = (email) => {
  const at = String(email ?? "").trim().toLowerCase();
  const c = nameCards.find((x) => String(x?.email ?? "").trim().toLowerCase() === at);
  return String(c?.name ?? "").trim() || at;
};
async function warmCards() {
  try {
    const { contacts } = await import(`./people.bridge.js${v}`);
    nameCards = await contacts();
  } catch { /* no names is the normal state on a new phone. */ }
}

async function showReceived(push = true) {
  const m = await offerScreens();
  if (!m) return;
  await warmCards();
  route = "received";
  mark("received", push);
  closeWide();
  await put(screen, m.mountReceived, "received", {
    close: () => history.back(),
    labelFor: labelForEmail,
    open: (offer) => showOffer(offer),
  });
}

async function showOffer(offer, push = true) {
  const m = await offerScreens();
  if (!m) return;
  await warmCards();
  // HELD RATHER THAN LOOKED UP BY ID, for the reason `mvp.edit.js` holds the
  // task it is editing: accepting deletes nothing but declining settles the
  // row, and a screen that re-read its subject from a list would redraw itself
  // empty at the moment it reported success.
  let held = offer;
  route = "offer";
  mark("offer", push);
  closeWide();
  await put(screen, m.mountOffer, "offer", {
    offer: () => held,
    config: partAConfig,
    labelFor: labelForEmail,
    say: (text) => { pending = text; },
    close: () => { held = null; history.back(); },
  });
}

async function showGiven(push = true) {
  const m = await offerScreens();
  if (!m) return;
  await warmCards();
  route = "given";
  mark("given", push);
  closeWide();
  const { account } = await import(`./auth.js${v}`);
  const who = await account.current().catch(() => null);
  await put(screen, m.mountGiven, "given", {
    owner: () => who?.id ?? null,
    labelFor: labelForEmail,
    say: (text) => { pending = text; },
    close: () => history.back(),
  });
}

/**
 * THE WORKFLOW SCREENS (session 164). Whole-window, like the alarms and the
 * account, for the same reason: a place you go to start or change something,
 * and every press there changes what other people's lists hold.
 */
async function showFlows(push = true) {
  const m = await load("mvp.flow.js", "The workflow screens");
  if (!m) return;
  await warmCards();
  route = "flows";
  mark("flows", push);
  closeWide();
  await put(screen, m.mountFlows, "flows", {
    close: () => history.back(),
    labelFor: labelForEmail,
    say: (text) => flashLine(text),
    openBuilder: (args) => showBuilder(args),
  });
}

async function showBuilder(args, push = true) {
  const m = await load("mvp.flow.js", "The workflow screens");
  if (!m) return;
  await warmCards();
  route = "builder";
  mark("builder", push);
  closeWide();
  await put(screen, m.mountBuilder, "builder", {
    ...args,
    close: () => history.back(),
    labelFor: labelForEmail,
    // The builder has no toast of its own. The line is fixed to the window, so
    // it outlives the builder closing and is read on the screen underneath.
    say: (text) => flashLine(text),
  });
}

/** One line at the foot of a whole-window screen, gone after a few seconds. */
function flashLine(text) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div");
  t.className = "toast";
  const s = document.createElement("span");
  s.textContent = text;
  t.appendChild(s);
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

// FROM ANYWHERE: the editor's workflow row, and the rail. Events rather than
// handed-in callbacks, because the editor is mounted in two places and would
// otherwise need this file's routes threaded through both.
window.addEventListener("cascade:open-flows", () => { if (started) showFlows(); });
window.addEventListener("cascade:open-flow", (e) => {
  if (!started) return;
  const d = e?.detail ?? {};
  if (d.runId) showBuilder({ mode: "run", runId: d.runId });
  else showBuilder({ mode: "start", taskId: d.taskId ?? null });
});

async function showAccount(push = true) {
  const m = await load("mvp.account.js", "The account screen");
  if (!m) return;
  const { mountAccount } = m;
  route = "account";
  mark("account", push);
  // The account screen takes the whole window in both layouts. It is a place you
  // go rather than a thing you work beside, and leaving the capture box open next
  // to a Sign out button offers to type into an account you are leaving.
  closeWide();
  await put(screen, mountAccount, "account", {
    openGiven: () => showGiven(),
    onBack: () => history.back(),
    onSignedOut: () => { started = false; gate(); },
  });
}

/**
 * Crossing the breakpoint mid-session. Dragging a window narrow while the panel
 * is open has to land somewhere, and the answer is the route a phone would be
 * on: the list, with the panel closed.
 */
/**
 * Crossing a breakpoint mid-session lands on the route a smaller window would be
 * on: the list, with whatever that width does not have room for closed. Dragging a
 * window narrow with three columns open has to land somewhere.
 */
const settle = () => {
  if (!started) return;
  if (route !== "list") return;
  closeWide();
  showList();
};
WIDE.addEventListener("change", settle);
ROOMY.addEventListener("change", settle);

/**
 * Three keys, and only where there is a keyboard to press them on. This is the
 * other half of "a web version": a window this size is being used with two hands,
 * and reaching for the mouse to put the caret in a box is the thing that makes a
 * stretched phone app feel like one.
 *
 * Nothing fires while a field has focus, so typing `n` into a task is typing an
 * `n`. Escape is the exception: it means "let go of this", which is only ever
 * asked from inside a field.
 */
window.addEventListener("keydown", (e) => {
  if (!started || e.metaKey || e.ctrlKey || e.altKey) return;
  const inField = /^(input|textarea)$/i.test(document.activeElement?.tagName ?? "");
  if (e.key === "Escape" && inField) { document.activeElement.blur(); return; }
  if (inField) return;
  if (e.key === "n") { e.preventDefault(); openTask(null); }
  else if (e.key === "/") { e.preventDefault(); here?.focusSearch?.(); }
});

/**
 * WHAT ARRIVED, SAID OUT LOUD.
 *
 * Three sessions have now been spent working out whether a change had reached the
 * browser or reached it and looked wrong. The stylesheet states its own version
 * in `--css-version` and the wide layout sets `--wide`; this reads both and puts
 * a line at the top of the screen when either disagrees with what the modules
 * think. A stale stylesheet used to be invisible. Now it names itself.
 *
 * It draws nothing when everything agrees, which is the normal case.
 */
async function start() {
  if (started) return;
  started = true;
  gateEl.style.display = "none";
  app.style.display = "";
  // NOT AWAITED AT ALL (session 141). This was `await account.current()`, which
  // is `getUser()`, which is a network call — and it sat in front of the list
  // being drawn and the alarms being armed, for one address printed on the
  // account screen. Offline it took twenty-six seconds to fail. `knownEmail()`
  // is whatever the session said the last time anything asked, held in memory.
  whoEmail = account.knownEmail();
  // And then ask the server, because the session's copy is as old as the token
  // and an address can change. Not awaited: nothing on the boot path may wait
  // on a network call ever again.
  account.current().then((u) => { if (u?.email) whoEmail = u.email; }).catch(() => {});
  // BEFORE THE LIST IS DRAWN AND BEFORE THE ALARMS ARE ARMED (session 125, his
  // call). A repeat the calendar walked past is closed as cancelled and its
  // next scheduled occurrence is spawned, so the list shows the row that is
  // actually next and the arming pass has a future instant to arm against.
  // Silent on purpose: nothing was asked for, so nothing is announced, and the
  // cancelled row is on the Done tab for anyone who looks.
  try {
    const { catchUpRepeats } = await import(`./catchup.js${v}`);
    const { tasks } = await import(`./store.select.js${v}`);
    await catchUpRepeats(tasks);
  } catch (e) {
    console.warn("catchup:", e?.message ?? e);
  }
  await showList();
  // The build's own honesty check, in `mvp.truth.js` since session 125. It is
  // handed the root and the breakpoint rather than reaching for them: this
  // file owns both.
  try {
    const { tellTheTruth } = await import(`./mvp.truth.js${v}`);
    await tellTheTruth(app, ROOMY);
  } catch (e) {
    console.warn("truth:", e?.message ?? e);
  }
  // The alarms, last. Off the Android shell every call in here is a no-op, so
  // this line is the whole of what the web app knows about ringing. It runs
  // after the list because the first thing it does is drain presses that
  // happened while the WebView was dead, and those are writes to the store.
  try {
    const { initAlarms } = await import(`./alarm.bridge.js${v}`);
    await initAlarms();
  } catch (e) {
    // An alarm that cannot arm is not a reason for a blank screen.
    console.warn("alarm: not started —", e?.message ?? e);
  }
  // The calendar, after it. Off the Android shell, and off while the switch on
  // the account screen is off, every call in here is a no-op. It runs last
  // because it writes to nothing in this app and reads everything: it is the
  // only thing here whose failure can cost nothing at all.
  try {
    const { initCalendar } = await import(`./calendar.bridge.js${v}`);
    await initCalendar();
  } catch (e) {
    console.warn("calendar: not started —", e?.message ?? e);
  }
  // HAND-OFFS (session 161, the first build in which anything presses them).
  // NOT AWAITED, and that is the whole of the care this needs: `initOffers`
  // reads the offer table, pulls the block list and drains whatever is queued,
  // which is three network calls, and session 141 is what three awaits on this
  // path cost — twenty-six seconds of blank screen and then the sign-in page,
  // with no alarm armed. It also re-runs itself on `online`, so a boot with no
  // signal loses nothing by this returning immediately.
  try {
    const { initOffers } = await import(`./offer.bridge.js${v}`);
    initOffers();
  } catch (e) {
    console.warn("offers: not started —", e?.message ?? e);
  }
  // WORKFLOWS (session 164). NOT AWAITED, for the reason every network read
  // on this path is not: session 141. It reads three tables, takes the steps
  // that have reached this person, and listens for tasks being finished.
  try {
    const { initFlows } = await import(`./flow.bridge.js${v}`);
    initFlows();
  } catch (e) {
    console.warn("workflows: not started —", e?.message ?? e);
  }
  // THE WEEKLY LOOK FOR A NEWER BUILD (session 155, his call). Last, and NOT
  // awaited: session 141 is why, three awaits on the boot path turned an
  // offline launch into twenty-six seconds of blank screen and the sign-in
  // page, with no alarm armed. Nothing here is worth one frame of the list.
  try {
    const { checkWeekly } = await import(`./update.js${v}`);
    checkWeekly();
  } catch (e) {
    console.warn("update: not checked —", e?.message ?? e);
  }
}

let whoEmail = "";

function gate() {
  app.style.display = "none";
  closeWide();
  here?.unmount?.();
  here = null;
  gateEl.style.display = "";
  mountGate(gateEl, start);
}

// THE BOOT DECISION, AND WHY IT ASKS THE WAY IT DOES (session 141, his report:
// "alarms do not ring when the mobile is not connected to the internet").
//
// This line used to be `await account.session()`. An access token lasts an
// hour, and `getSession()` on an expired one tries to refresh it over the
// network: offline that retries and takes twenty-six seconds to answer `null`.
// So an offline launch showed a blank screen for half a minute and then the
// SIGN-IN PAGE, `start()` never ran, and nothing armed a single alarm. The
// Android half was never at fault — it re-arms from its own store after a
// reboot with no network at all. It was never being told what to arm.
//
// `sessionSoon` asks the same question, waits two and a half seconds for the
// server, and otherwise trusts what this app wrote down last time. Signing in
// is local knowledge; the network is for syncing.
//
// Recovery is asked twice: once from the address, and again after the session
// question, because a reset link can also announce itself while the client
// starts up. Either way the person lands on "choose a new password", never
// straight in with the old one still set.
if (!configured()) await start();
else if (recoveryInUrl()) gate();
else if ((await account.sessionSoon()) && !recoveryInUrl()) await start();
else gate();
