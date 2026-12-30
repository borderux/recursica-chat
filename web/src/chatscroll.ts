// SPDX-License-Identifier: AGPL-3.0-only
// Where a chat's message list sits (ui/chatscroll.ts wires it to the page). A chat opens at its
// newest message. While the reader is at the bottom, or near it, new messages and content that grows
// late (pictures, cards) keep it there. Once the reader scrolls up, nothing moves them. Each chat
// remembers, for the rest of the session, the message the reader had scrolled up to; coming back to
// that chat puts that message where it was. A chat the reader left at the bottom opens at the newest.

/** How near the bottom, in pixels, still counts as at the bottom. */
export const NEAR_BOTTOM = 80;

/** The message list as this file needs it. Row tops are in the list's own scroll coordinates. */
export interface ScrollBox {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
  /** The top of a message's row, or null when that message isn't on the page. */
  rowTop(id: string): number | null;
  /** The first message row that shows at least in part, or null when there is none. */
  firstShown(): { id: string; top: number } | null;
  /** The question's card at the end of the list that waits for an answer: its question's id, and where it begins. */
  asks?(): { id: string; top: number } | null;
}

/** A spot the reader scrolled up to: a message, and how far below the list's top edge its row sat. */
export interface Spot {
  id: string;
  offset: number;
}

/** Each chat's spot, by chat id. A chat that isn't here opens at its newest message. */
export type ScrollMemory = Map<string, Spot>;

/** The memory the page uses: one per session. */
export const sessionSpots: ScrollMemory = new Map();

export function nearBottom(b: Pick<ScrollBox, "scrollTop" | "scrollHeight" | "clientHeight">, near = NEAR_BOTTOM): boolean {
  return b.scrollHeight - b.scrollTop - b.clientHeight < near;
}

/** One chat's scroll position, for as long as the chat is open. */
export class ChatScroll {
  private box: ScrollBox | null = null;
  private pinned: boolean;
  /** The spot to hold until the reader scrolls, when they came back to a chat they had scrolled up in. */
  private held: Spot | null;
  /** The position this code last set, so its own scroll event isn't taken for the reader's. */
  private moved: number | null = null;

  /**
   * Whether the list stays at the bottom. The chat's other code sets it to false before it moves the
   * list itself (loading earlier messages, a jump to a message), which also drops a held spot.
   */
  readonly stick: { current: boolean };

  /** The question whose card the reader has moved in, or answered: from then on the list's end is its end. */
  private read = "";
  private asked = "";

  readonly chatId: string;
  private memory: ScrollMemory;

  constructor(chatId: string, memory: ScrollMemory = sessionSpots) {
    this.chatId = chatId;
    this.memory = memory;
    this.held = memory.get(chatId) ?? null;
    this.pinned = !this.held;
    const self = this;
    this.stick = {
      get current() {
        return self.pinned;
      },
      set current(v: boolean) {
        self.pinned = v;
        self.held = null;
      },
    };
  }

  attach(box: ScrollBox | null): void {
    this.box = box;
  }

  /** After the list's content or size changed: keep it at the bottom, or keep the held spot in place. */
  settle(): void {
    const b = this.box;
    if (!b) return;
    const card = b.asks?.() ?? null;
    if (card && card.id !== this.asked) {
      this.asked = card.id;
      // a card that changed in its place under the reader's eyes begins anew too
      if (!this.pinned && !this.held && b.scrollTop >= card.top - NEAR_BOTTOM) this.pinned = true;
    }
    const end = b.scrollHeight - b.clientHeight;
    // a card higher than the list shows its beginning: the question, and what it's about
    if (this.pinned) this.set(b, card && card.id !== this.read ? Math.min(end, card.top - 8) : end);
    else if (this.held) {
      const top = b.rowTop(this.held.id);
      // the message isn't among the ones loaded now: the oldest loaded is the nearest to it
      this.set(b, top === null ? 0 : top - this.held.offset);
    }
  }

  /** On the list's scroll event. */
  scrolled(): void {
    const b = this.box;
    if (!b) return;
    const ours = this.moved !== null && Math.abs(b.scrollTop - this.moved) < 1;
    this.moved = null;
    if (ours) return;
    this.read = this.asked;
    this.held = null;
    this.pinned = nearBottom(b);
    this.remember();
  }

  private remember(): void {
    const shown = this.pinned ? null : this.box?.firstShown();
    if (shown) this.memory.set(this.chatId, { id: shown.id, offset: shown.top - this.box!.scrollTop });
    else this.memory.delete(this.chatId);
  }

  private set(b: ScrollBox, top: number): void {
    const before = b.scrollTop;
    b.scrollTop = Math.max(0, top);
    // the browser clamps the value; no scroll event comes when nothing changed
    if (b.scrollTop !== before) this.moved = b.scrollTop;
  }
}
