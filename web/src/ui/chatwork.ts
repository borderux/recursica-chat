// SPDX-License-Identifier: AGPL-3.0-only
// The open chat's messages and tasks, for a bubble or a card that shows its agent's work.
import { createContext } from "react";
import type { Message, Task } from "../api.ts";

export const ChatWork = createContext<{ msgs: Message[]; tasks: Task[]; /** agents that still work though their work was stopped (agentsnow.ts) */ winding?: Set<string> }>({ msgs: [], tasks: [] });
