// SPDX-License-Identifier: AGPL-3.0-only
// The phone layout, from upstream's web app: under 760px one pane at a time (a list, or the thing picked
// from it, with a back bar), and the rail becomes a bar at the bottom. The styles are in phone.css.
import { useSyncExternalStore } from "react";

export const PHONE_QUERY = "(max-width: 760px)";
/** A phone or a tablet: the board shows one column at a time, under tabs. */
export const NARROW_QUERY = "(max-width: 1023px)";

// one listener per width for the whole app, as upstream has it: a listener per message made too many updates
function width(query: string) {
  const media = typeof matchMedia === "function" ? matchMedia(query) : null;
  const listeners = new Set<() => void>();
  media?.addEventListener("change", () => {
    for (const fn of listeners) fn();
  });
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  };
  const is = (): boolean => !!media?.matches;
  return { is, use: (): boolean => useSyncExternalStore(subscribe, is) };
}
const phone = width(PHONE_QUERY);
const narrow = width(NARROW_QUERY);
export const isPhone = phone.is;
export const usePhone = phone.use;
export const useNarrow = narrow.use;

/** Where "Back" goes on a phone when something picked from a list is open, or null: a list, or a screen of its own. */
export function phoneBack(path: string): string | null {
  const [p, q] = path.split("?");
  const [a, b, c] = p.split("/").filter(Boolean);
  const of = new URLSearchParams(q ?? "");
  if (a === "chats" && b) return of.get("info") === "1" ? `/chats/${b}` : "/chats";
  if (a === "settings" && b) return "/settings";
  if (a === "memory" && of.get("f")) return "/memory";
  if (a === "agents" && b) return c ? `/agents/${b}` : "/people";
  return null;
}
