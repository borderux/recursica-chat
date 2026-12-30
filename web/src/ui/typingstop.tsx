// SPDX-License-Identifier: AGPL-3.0-only
// Stop beside an agent's dots: it works, and its work has no message of its own yet. The press writes
// "@agent stop" in the person's name, as if they had typed it, for that is what every agent obeys.
import { useState } from "react";
import { api } from "../api.ts";
import { STOPPING } from "../agentvoice.ts";
import { useStore } from "../store.tsx";

export function TypingStop({ chatId, handle }: { chatId: string; handle: string }) {
  const { fail } = useStore();
  const [sent, setSent] = useState(false);
  if (sent) return <span className="small muted" data-stopping>{STOPPING}</span>;
  const stop = () => {
    setSent(true);
    api.post(`/api/chats/${chatId}/messages`, { body: `@${handle} stop` }).catch((e) => {
      setSent(false);
      fail(e);
    });
  };
  return (
    <button type="button" className="btn sm" onClick={stop} data-stop-typing>
      Stop
    </button>
  );
}
