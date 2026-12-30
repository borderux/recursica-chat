// SPDX-License-Identifier: AGPL-3.0-only
// The one or two buttons under an agent's message (server/src/messagebuttons.ts), and after a press one
// short line in their place: what was chosen, and by whom.
import { useContext, useState } from "react";
import { api, type Message } from "../api.ts";
import { useStore } from "../store.tsx";
import { buttonsOf, mayPress, pressedLine } from "../messagebuttons.ts";
import { whoMayAnswer } from "../workroles.ts";
import { fullTime } from "./ui.tsx";
import { AnswersInChat } from "./answersinchat.tsx";
import { useMyRoles } from "./workroles.tsx";
import "../messagebuttons.css";

export function MessageButtons({ m }: { m: Message }) {
  const { users, fail } = useStore();
  const mine = useMyRoles();
  const [busy, setBusy] = useState(false);
  const said = useContext(AnswersInChat).has(m.id);
  const b = buttonsOf(m);
  // pressed, and the person's own bubble says what (server/src/answerbubble.ts)
  if (!b || (b.pressed && said)) return null;
  if (b.pressed)
    return (
      <div className="mb-line" data-button-pressed title={fullTime(b.pressed.at)}>
        {pressedLine(b.pressed.label, users.find((u) => u.id === b.pressed!.by)?.name ?? "someone")}
      </div>
    );
  const may = mayPress(b, mine);
  const press = async (value: string) => {
    setBusy(true);
    try {
      await api.post(`/api/messages/${m.id}/press`, { value });
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mb-row" data-message-buttons>
      {b.list.map((x) => (
        <button key={x.value} className="btn sm" data-press={x.value} disabled={busy || !may} onClick={() => press(x.value)}>
          {x.label}
        </button>
      ))}
      {!may && <span className="mb-line">For {whoMayAnswer(b.workRoles)}</span>}
    </div>
  );
}
