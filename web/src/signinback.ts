// SPDX-License-Identifier: AGPL-3.0-only
// Back after sign-in: a route that needs a signed-in person (an internal app's ticket,
// server/src/apptickets.ts) sends a signed-out one to /?back=<that route>. The address is kept in this
// tab's sessionStorage for a while, so it survives a sign-in with Google, which comes back to "/", and
// the app goes there once someone has signed in. Only an internal app's ticket route is taken.

const KEY = "cc:signin-back";
const KEEP_MS = 15 * 60_000;
const BACK = /^\/api\/apps\/[a-z0-9-]{1,32}\/open(\?next=[^#]*)?$/;

/** Whether this is an address the app may go back to after sign-in. */
export const backAllowed = (to: unknown): to is string => typeof to === "string" && BACK.test(to);

/** Keeps the address in ?back=, when it's one the app may go back to. */
export function rememberBack(search: string, store: Pick<Storage, "setItem"> = sessionStorage, now = Date.now()): void {
  const to = new URLSearchParams(search).get("back");
  if (backAllowed(to)) store.setItem(KEY, JSON.stringify({ to, until: now + KEEP_MS }));
}

/** The kept address, once: it's forgotten as it's read. null when there's none, or it's too old. */
export function takeBack(store: Pick<Storage, "getItem" | "removeItem"> = sessionStorage, now = Date.now()): string | null {
  const raw = store.getItem(KEY);
  if (raw === null) return null;
  store.removeItem(KEY);
  try {
    const { to, until } = JSON.parse(raw);
    return backAllowed(to) && typeof until === "number" && until > now ? to : null;
  } catch {
    return null;
  }
}
