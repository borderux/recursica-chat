// SPDX-License-Identifier: AGPL-3.0-only
// Small menus on a question's card: several settings of one thing, such as a layout's header and footer,
// each with its choices, under one question. A service's to ask (taskcomments.ts), and a question whose
// choices name no menu is as before.
//
// - A choice may take `menu`, the name of the menu it's in, one line of 1 to MAX_MENU characters. The card
//   shows a menu for each name, in the order they first come, and the choices without one as buttons.
// - `now: true` beside `menu`: the choice in use now, at most one in a menu. The closed menu shows it, and
//   it can't be the answer, since it changes nothing.
// - `unavailable` beside `menu`: why the choice can't be picked, as in a dropdown (questionpick.ts).
// - Such a question holds up to MAX_PICK_CHOICES choices, at most MAX_CHOICES of them outside the menus.
//   It takes no `pick`, and none of its choices is recommended, takes files or, in a menu, waits for a note.
//   It may take an answer in the person's own words (ownAnswer).
// - The answer is one choice, as ever: { choice }. A pick in a menu answers at once. Its body, and every
//   sentence about it, names the menu too: "Header: No header".
// - GET /api/service/features carries questionMenus, always true. It says as well that a picture's spot
//   may be left out (questionseries.ts), so a service sends either only to a server that shows it.
import { CommentRefusal, MAX_CHOICES, type Choice } from "./taskcomments.ts";
import { parseUnavailable } from "./questionpick.ts";

export const MAX_MENU = 40;

const refuse = (why: string): never => {
  throw new CommentRefusal(400, why);
};
const given = (v: unknown) => v !== undefined && v !== null;

/** Whether a request's choices hold one that names a menu. */
export const asksMenus = (raw: unknown): boolean => Array.isArray(raw) && raw.some((c) => given(c?.menu));

/** A choice's menu, whether it's in use now, and why it can't be picked, from a request. Throws a 400. */
export function parseMenu(c: Record<string, unknown>, n: number): Pick<Choice, "menu" | "now" | "unavailable"> {
  if (given(c.now) && typeof c.now !== "boolean") refuse(`choice ${n}'s now must be true or false`);
  if (c.recommended === true || c.file === true) refuse(`choice ${n}: a question with menus recommends nothing and takes no files`);
  if (!given(c.menu)) {
    if (c.now === true || given(c.unavailable)) refuse(`choice ${n} names no menu: now and unavailable are for a choice in one`);
    return {};
  }
  const menu = typeof c.menu === "string" ? c.menu.trim() : "";
  if (!menu || /[\r\n]/.test(menu) || menu.length > MAX_MENU) refuse(`choice ${n}'s menu must be its name, one line of 1 to ${MAX_MENU} characters`);
  if (c.note === true) refuse(`choice ${n} is in a menu: it can't wait for a note`);
  const unavailable = parseUnavailable(c.unavailable, n);
  if (c.now === true && unavailable) refuse(`choice ${n} is in use now: it can't be unavailable`);
  return { menu, ...(c.now === true ? { now: true as const } : {}), ...(unavailable ? { unavailable } : {}) };
}

/** The menus and the choices outside them fit each other. Throws a 400. */
export function checkMenus(choices: readonly Choice[]): void {
  const outside = choices.filter((c) => !c.menu).length;
  if (outside > MAX_CHOICES) refuse(`a question has at most ${MAX_CHOICES} choices outside its menus, not ${outside}`);
  for (const menu of new Set(choices.flatMap((c) => c.menu ?? []))) if (choices.filter((c) => c.menu === menu && c.now).length > 1) refuse(`menu "${menu}" has more than one choice in use now`);
  if (!choices.some((c) => !c.now && !c.unavailable)) refuse("no choice can be picked: leave at least one that isn't in use now and isn't unavailable");
}

/** The choice an answer takes, its label with its menu's name. Refuses (400) one in use now, and one that can't be picked. */
export function menuAnswer(c: Choice | undefined): Choice | undefined {
  if (!c?.menu) return c;
  if (c.now) refuse(`"${choiceText(c)}" is in use already`);
  if (c.unavailable) refuse(`"${choiceText(c)}" can't be picked: ${c.unavailable}`);
  return { ...c, label: choiceText(c) };
}

/** A choice in words that stand alone: its label, after its menu's name when it's in one. */
export const choiceText = (c: Pick<Choice, "label" | "menu">): string => (c.menu ? `${c.menu}: ${c.label}` : c.label);
