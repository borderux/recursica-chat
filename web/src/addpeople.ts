// SPDX-License-Identifier: AGPL-3.0-only
// Who a chat's windows offer to add: "Add a person" in its info, and New chat (screens/Chats.tsx). Never
// someone deactivated (server/src/deactivate.ts); the server refuses them too. Apart from React, so the
// tests can reach it.
import type { User } from "./api.ts";

/** The people to offer: everyone who isn't deactivated, but not the ids in `except` (already in the chat). */
export const peopleToAdd = <U extends Pick<User, "id" | "deactivated">>(users: U[], except: string[]): U[] => users.filter((u) => !u.deactivated && !except.includes(u.id));
