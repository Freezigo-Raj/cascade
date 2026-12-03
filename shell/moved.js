// Cascade — the strip that says the app has moved (session 165).
//
// The app now lives at `cascade.freezigo.in`, an address Freezigo owns, so it
// never has to move again when a GitHub account or a host changes. The SAME
// code is served from the old address, `freezigo-raj.github.io/cascade`, and
// there, and only there, this draws one strip at the top of the list.
//
// WHY A STRIP AND NOT A REDIRECT. Browser storage belongs to one address. The
// new address starts empty, and the tasks come back from Supabase when he signs
// in, but anything this phone has NOT yet sent would be left behind on the old
// address for ever. So the button to go appears only once this phone's outbox
// is empty, and the strip says how many changes are still waiting until then.
//
// INSIDE THE ANDROID APP the answer is a new APK, not a link: the old APK loads
// its screens from the old address and the alarm plugin only talks to the
// address the APK was built for. So there the strip offers the new APK, which
// is downloaded from `raw.githubusercontent.com` for the reason
// `mvp.account.js` gives (a WebView does nothing with a file on its own host).

const v = new URL(import.meta.url).search;
const { el, button } = await import(`./mvp.paint.js${v}`);
const { mode, sync } = await import(`./store.select.js${v}`);

export const OLD_HOST = "freezigo-raj.github.io";
export const NEW_URL = "https://cascade.freezigo.in/";
export const NEW_APK = "https://raw.githubusercontent.com/freezigo/cascade/main/app-debug.apk";

/** Whether this copy of the app is the one at the old address. */
export function onOldHost(host = location.hostname) {
  return host === OLD_HOST;
}

const inApk = () => Boolean(window.Capacitor?.isNativePlatform?.());

/**
 * Draw the strip into `root`, and keep it right as the outbox drains.
 * Returns an unmount, like every screen piece here.
 */
export function mountMoved(root) {
  if (!onOldHost()) {
    root.style.display = "none";
    return { unmount() {} };
  }
  let alive = true;

  async function draw() {
    if (!alive) return;
    const waiting = mode === "sync" && sync ? (await sync.status().catch(() => ({ waiting: 0 }))).waiting : 0;
    root.innerHTML = "";
    root.style.display = "";
    const box = el("div", "moved");
    box.appendChild(el("div", "moved-title", "Cascade has moved to cascade.freezigo.in"));
    if (waiting) {
      box.appendChild(el("div", "moved-said",
        `${waiting === 1 ? "1 change on this phone has" : `${waiting} changes on this phone have`} not reached the server yet. ` +
        "Stay here until this says nothing is waiting, so nothing is left behind."));
    } else if (inApk()) {
      box.appendChild(el("div", "moved-said",
        "Install the new Android app over this one. Sign in again once, and every task comes back."));
      const a = el("a", "act pill go", "Get the new Android app");
      a.href = NEW_APK;
      a.target = "_blank";
      a.rel = "noopener";
      box.appendChild(a);
    } else {
      box.appendChild(el("div", "moved-said",
        "Everything on this phone is saved. Open the new address, sign in once, and add it to your home screen. Your tasks come back on their own."));
      box.appendChild(button("act pill go", "Open the new Cascade", () => { location.href = NEW_URL; }));
    }
    root.appendChild(box);
  }

  draw();
  const again = () => { draw().catch(() => {}); };
  window.addEventListener("cascade:store-changed", again);
  window.addEventListener("online", again);
  const timer = setInterval(again, 15_000);
  return {
    unmount() {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("cascade:store-changed", again);
      window.removeEventListener("online", again);
    },
  };
}
