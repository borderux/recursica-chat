// SPDX-License-Identifier: AGPL-3.0-only
// Where a chat's message list sits (web/src/chatscroll.ts, wired in web/src/ui/chatscroll.ts): a chat
// opens at its newest message, also once late content (pictures, cards) has grown; it comes back to
// the spot the reader had scrolled up to; new messages keep it at the bottom only while the reader is
// at or near the bottom.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ChatScroll, NEAR_BOTTOM, nearBottom, type ScrollBox, type ScrollMemory } from "../web/src/chatscroll.ts";

const src = (p: string) => readFileSync(new URL(`../web/src/${p}`, import.meta.url), "utf8");

// ---------------------------------------------------------------- a fake message list
// Rows stacked top to bottom; the browser clamps scrollTop to what the content allows.
class FakeList implements ScrollBox {
  card: string | null = null;
  asks() {
    return this.card ? { id: this.card, top: this.rowTop(this.rows.at(-1)!.id)! } : null;
  }
  private top = 0;
  rows: { id: string; h: number }[];
  readonly clientHeight: number;
  constructor(rows: { id: string; h: number }[], clientHeight = 500) {
    this.rows = rows;
    this.clientHeight = clientHeight;
  }
  get scrollHeight() {
    return Math.max(this.clientHeight, this.rows.reduce((s, r) => s + r.h, 0));
  }
  get scrollTop() {
    return this.top;
  }
  set scrollTop(v: number) {
    this.top = Math.min(Math.max(0, v), this.scrollHeight - this.clientHeight);
  }
  get bottomGap() {
    return this.scrollHeight - this.top - this.clientHeight;
  }
  rowTop(id: string) {
    let y = 0;
    for (const r of this.rows) {
      if (r.id === id) return y;
      y += r.h;
    }
    return null;
  }
  firstShown() {
    let y = 0;
    for (const r of this.rows) {
      if (y + r.h > this.top) return { id: r.id, top: y };
      y += r.h;
    }
    return null;
  }
  /** Where a row's top shows, measured from the list's top edge. */
  shownAt(id: string) {
    return this.rowTop(id)! - this.top;
  }
}

const rows = (n: number, from = 0, h = 100) => Array.from({ length: n }, (_, i) => ({ id: `m${from + i}`, h }));

// opens the chat the way the page does: the list shows up, then settles after each render
function open(chatId: string, list: FakeList, memory: ScrollMemory) {
  const s = new ChatScroll(chatId, memory);
  s.attach(list);
  s.settle();
  return s;
}

// the reader scrolls: the position changes, then the browser sends a scroll event
function readerScrolls(s: ChatScroll, list: FakeList, top: number) {
  list.scrollTop = top;
  s.scrolled();
}

// ---------------------------------------------------------------- a chat opens at its newest message
test("a chat opened for the first time lands at its newest message", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  assert.equal(list.bottomGap, 0);
  assert.equal(s.stick.current, true);
});

test("late content that grows after the messages load still ends at the newest message", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  // a picture in the last message loads, then a card above it renders taller
  list.rows[29].h = 400;
  list.rows[27].h = 260;
  // the browser's scroll event for the first settle comes after the growth: it isn't the reader's
  s.scrolled();
  assert.equal(s.stick.current, true, "the list's own move doesn't count as the reader scrolling up");
  s.settle(); // the size watcher sees the rows grow
  assert.equal(list.bottomGap, 0);
});

test("a chat with no messages yet, then its messages, opens at the newest", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList([]);
  const s = open("c1", list, memory);
  list.rows = rows(20);
  s.settle();
  assert.equal(list.bottomGap, 0);
});

// ---------------------------------------------------------------- each chat remembers its spot
test("coming back to a chat the reader scrolled up in puts the same message where it was", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  readerScrolls(s, list, 1234);
  assert.equal(s.stick.current, false);
  const before = { id: "m12", at: list.shownAt("m12") };
  assert.deepEqual(memory.get("c1"), { id: "m12", offset: before.at });

  // another chat opens and is left at its bottom; it doesn't disturb the first chat's spot
  const other = new FakeList(rows(10, 0, 80));
  open("c2", other, memory);
  assert.equal(other.bottomGap, 0);
  assert.equal(memory.has("c2"), false);

  // back to the first chat: two new messages came in meanwhile and the oldest one dropped out
  const again = new FakeList([...rows(29, 1), ...rows(2, 30)]);
  const s2 = open("c1", again, memory);
  assert.equal(s2.stick.current, false);
  assert.equal(again.shownAt("m12"), before.at);

  // a picture above that message loads: the message stays put until the reader scrolls
  again.rows[3].h = 300;
  s2.settle();
  assert.equal(again.shownAt("m12"), before.at);

  // the reader scrolls; the spot is theirs again, and no longer held
  readerScrolls(s2, again, 900);
  again.rows[2].h = 300;
  s2.settle();
  assert.equal(again.scrollTop, 900);
});

test("coming back to a chat the reader left at the bottom lands at its newest message", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  readerScrolls(s, list, 1000);
  assert.ok(memory.has("c1"));
  readerScrolls(s, list, list.scrollHeight); // back down to the bottom
  assert.equal(memory.has("c1"), false);

  const again = new FakeList(rows(35)); // with newer messages
  open("c1", again, memory);
  assert.equal(again.bottomGap, 0);
});

test("a remembered message that isn't loaded any more opens at the oldest loaded one", () => {
  const memory: ScrollMemory = new Map([["c1", { id: "gone", offset: 20 }]]);
  const list = new FakeList(rows(30, 500));
  const s = open("c1", list, memory);
  assert.equal(list.scrollTop, 0);
  assert.equal(s.stick.current, false);
});

// ---------------------------------------------------------------- new messages
test("near the bottom, new messages keep the list at the bottom", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  readerScrolls(s, list, list.scrollTop - (NEAR_BOTTOM - 30)); // a little up, still near
  assert.equal(s.stick.current, true);
  assert.equal(memory.has("c1"), false);
  list.rows.push(...rows(3, 30));
  s.settle();
  assert.equal(list.bottomGap, 0);
});

test("scrolled up, new messages don't move the list", () => {
  const memory: ScrollMemory = new Map();
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  readerScrolls(s, list, 800);
  list.rows.push(...rows(3, 30, 300));
  s.settle();
  assert.equal(list.scrollTop, 800);
});

test("near the bottom means less than the threshold below the shown part", () => {
  assert.equal(nearBottom({ scrollTop: 1000 - 500 - 79, scrollHeight: 1000, clientHeight: 500 }), true);
  assert.equal(nearBottom({ scrollTop: 1000 - 500 - 80, scrollHeight: 1000, clientHeight: 500 }), false);
});

test("loading earlier messages or a jump to a message stops the pinning and drops a held spot", () => {
  const memory: ScrollMemory = new Map([["c1", { id: "m10", offset: 0 }]]);
  const list = new FakeList(rows(30));
  const s = open("c1", list, memory);
  assert.equal(list.shownAt("m10"), 0);
  s.stick.current = false; // what loadEarlier and the story jump do before they move the list
  list.scrollTop = 0;
  s.settle();
  assert.equal(list.scrollTop, 0, "the held spot no longer pulls the list back");
});

// ---------------------------------------------------------------- the wiring on the page
test("the chat screen uses the scroll keeper and marks its message rows", () => {
  const chats = src("screens/Chats.tsx");
  assert.match(chats, /useChatScroll\(chatId, threadRef\)/);
  assert.match(chats, /useLayoutEffect\(settle, \[order, typing\]\)/);
  assert.match(chats, /onScroll=\{onScroll\}/);
  assert.match(chats, /<div data-msg-id=\{m\.id\} className=\{"m"/, "chat bubbles carry their message id");
  assert.doesNotMatch(chats, /stick\.current = true/, "a reload doesn't pull a reader who scrolled up to the bottom");
  const hook = src("ui/chatscroll.ts");
  assert.match(hook, /new ResizeObserver\(\(\) => scroll\.settle\(\)\)/, "late size changes settle the list again");
  assert.match(hook, /new MutationObserver/, "new rows are watched for size changes too");
});

test("a question's card higher than the list shows its beginning, until the reader moves in it", () => {
  const list = new FakeList([...rows(5), { id: "q", h: 900 }]);
  list.card = "q1";
  const chat = open("c-tall", list, new Map());
  assert.equal(list.shownAt("q"), 8);
  list.scrollTop = list.scrollHeight;
  chat.scrolled();
  chat.settle();
  assert.equal(list.bottomGap, 0, "read to its end, it stays there");
  // the change is made: the same card, a new question, from its beginning
  list.card = "q2";
  chat.settle();
  assert.equal(list.shownAt("q"), 8);
  // a low card stands at the end, as any message
  list.rows = [...rows(9), { id: "q", h: 200 }];
  list.card = "q3";
  chat.settle();
  assert.equal(list.bottomGap, 0);
});
