// SPDX-License-Identifier: AGPL-3.0-only
// Under the sender's own message: each agent or person it @mentioned who isn't in the chat, with a
// button to add them when the sender may add members. Once added, the server hands them the message
// and drops the line (server/src/notinchat.ts). Words and rules: web/src/notinchat.ts.
import { useState } from "react";
import { api } from "../api.ts";
import { useStore } from "../store.tsx";
import { ADD_LABEL, addedToast, mayAddMembers, notInChatFor, notInChatText, type NotInChat } from "../notinchat.ts";
import type { Message } from "../api.ts";
import "../notinchat.css";

export function NotInChatNote({ m }: { m: Message }) {
  const { me, chat, toast, fail } = useStore();
  const [busy, setBusy] = useState("");
  const list = notInChatFor(m, me.id);
  if (!list.length) return null;
  const canAdd = mayAddMembers(chat(m.chatId));
  const add = async (x: NotInChat) => {
    setBusy(x.id);
    try {
      await api.post(`/api/chats/${m.chatId}/members`, { type: x.type, id: x.id });
      toast(addedToast(x, m.ts));
    } catch (e) {
      fail(e);
    } finally {
      setBusy("");
    }
  };
  return (
    <div className="not-in-chat" role="status">
      {list.map((x) => (
        <span key={x.type + x.id} className="not-in-chat-line">
          {notInChatText(x, m.ts)}{" "}
          {canAdd && (
            <button className="linkbtn" disabled={busy === x.id} onClick={() => add(x)}>
              {ADD_LABEL}
            </button>
          )}
        </span>
      ))}
    </div>
  );
}
