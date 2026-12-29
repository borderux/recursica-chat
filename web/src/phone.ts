// SPDX-License-Identifier: AGPL-3.0-only
// The phone layout, from upstream's web app: under 760px one pane at a time (a list, or the thing picked
// from it, with a back bar), and the rail becomes a bar at the bottom. The styles are in phone.css.
import { useSyncExternalStore } from "react";

export const PHONE_QUERY = "(max-width: 760px)";
const media = typeof matchMedia === "function" ? matchMedia(PHONE_QUERY) : null;
export const isPhone = (): boolean => !!media?.matches;
// one listener for the whole app, as upstream has it: a listener per message made too many updates
const listeners = new Set<() => void>();
media?.addEventListener("change", () => {
  for (const fn of listeners) fn();
});
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const usePhone = (): boolean => useSyncExternalStore(subscribe, isPhone);

/** Where "Back" goes on a phone when something picked from a list is open, or null: a list, or a screen of its own. */
export function phoneBack(path: string): string | null {
  const [p, q] = path.split("?");
  const [a, b] = p.split("/").filter(Boolean);
  if (a === "chats" && b) return new URLSearchParams(q ?? "").get("info") === "1" ? `/chats/${b}` : "/chats";
  return null;
}
