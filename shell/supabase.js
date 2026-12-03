// Cascade Part A — one client, made once.
//
// Two modules need Supabase: the store and the account. Two clients would mean
// two copies of the session, and the second one finds out about a sign-out when
// something fails rather than when it happens. So the client is made here, once,
// and both import it.
//
// `persistSession` is what makes a refresh keep you signed in, and
// `autoRefreshToken` is what stops an access token expiring under a tab left
// open overnight. Both are on by default in supabase-js; they are written out
// because this app is a tab left open overnight.

import { createClient } from "@supabase/supabase-js";
// The query `app.js` and `boot.js` append is carried on to whatever this file
// imports. Without it the browser resolves `./x.js` to the address it already
// has cached and serves yesterday's copy from a page that is otherwise fresh,
// which reads as a fix that did not work rather than as a file that was never
// fetched. `index.html` says the same thing about `boot.js`.
const v = new URL(import.meta.url).search;
const { SUPABASE_URL, SUPABASE_ANON_KEY, configured } = await import(`./env.js${v}`);

let made = null;

/**
 * What the address said when this page was opened, read before any client
 * exists. The client reads the session out of the address and then wipes it,
 * so anything asked of the address later gets the wrong answer.
 *
 * `recovery` also turns true if the client announces PASSWORD_RECOVERY while
 * it starts. That event fires once, during start-up, before any screen has
 * had a chance to listen for it, so it is caught here and kept.
 */
const startHash = new URLSearchParams(location.hash.replace(/^#/, ""));
const startQuery = new URLSearchParams(location.search);
export const arrival = {
  recovery: startHash.get("type") === "recovery" || startQuery.get("type") === "recovery",
  code: startQuery.has("code"),
  error: startHash.get("error_description") || startQuery.get("error_description") || "",
};

/**
 * The client, or null when `env.js` is empty. Null is the signal the rest of
 * the shell reads to stay local, so nothing has to ask twice whether Supabase
 * is set up.
 */
export function client() {
  if (!configured()) return null;
  if (!made) {
    made = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        // The reset and confirmation links come back with their session in the
        // URL fragment. Reading it here is what turns the click into a session.
        detectSessionInUrl: true,
        // Implicit, not PKCE (build 82, his report: "the forgot password link
        // opened the sign in page only"). PKCE keeps a secret in the storage
        // of the browser that ASKED for the link, and the link only works in
        // that same browser. Asked from the Android app, the email opens in
        // Chrome, which has no secret, so the link quietly failed and showed
        // the sign-in page. Implicit links carry everything they need and work
        // wherever they are opened.
        flowType: "implicit",
      },
    });
    made.auth.onAuthStateChange((event) => {
      if (event === "PASSWORD_RECOVERY") arrival.recovery = true;
    });
  }
  return made;
}
