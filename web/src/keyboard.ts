// SPDX-License-Identifier: AGPL-3.0-only
// A phone's keyboard over the page. Chrome makes the page shorter by itself (index.html asks for it with
// "interactive-widget"). Safari on an iPhone doesn't: it lays the keyboard over the page and moves the page
// up. So while the visible part is clearly shorter than the window, --seen holds its height, and phone.css
// lays the app and its windows out in that, with the field being written in above the keyboard.
import { isPhone } from "./phone.ts";

/** The visible height while a keyboard covers part of the page, or null: no keyboard, or only zoomed in. */
export function seenHeight(v: { height: number; scale: number }, windowHeight: number): number | null {
  return v.scale <= 1.01 && windowHeight - v.height > 120 ? Math.round(v.height) : null;
}

export function followKeyboard() {
  const v = window.visualViewport;
  if (!v) return;
  let last: number | null = null;
  const fit = () => {
    const h = isPhone() ? seenHeight(v, window.innerHeight) : null;
    const root = document.documentElement;
    if (h === null) root.style.removeProperty("--seen");
    else root.style.setProperty("--seen", `${h}px`);
    if (h !== null) window.scrollTo(0, 0);
    if (h !== null && h !== last) document.activeElement?.scrollIntoView({ block: "nearest" });
    last = h;
  };
  v.addEventListener("resize", fit);
  v.addEventListener("scroll", fit);
}
