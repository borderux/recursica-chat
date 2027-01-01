# HTTP API

The web and desktop apps use a JSON API served by the CircleChat server. This page lists every route. The source is `server/src/api.ts` and `server/src/server.ts`.

The API has no version prefix. It changes with the server, so check the [changelog](../CHANGELOG.md) when you upgrade.

## Conventions

| Topic | Rule |
|---|---|
| Base URL | The server address, for example `https://chat.example.com`. |
| Format | JSON request and response bodies. Send `content-type: application/json`. |
| Auth | The `cc_session` cookie set by `/api/setup`, `/api/login`, `/api/invites/accept/:token` or `/sso`. The same session token, or a personal API key (`cc_...` created in Settings, API keys), is accepted as `Authorization: Bearer <token>`. API keys act with the user's current role and chat access, and cannot manage API keys, manage invites, change the password or use `/sso`. |
| Errors | `{ "error": "message" }` with status 400 (bad input), 401 (not signed in or wrong password), 403 (role too low), 404, 409 (conflict), 429 (too many wrong passwords) or 502 (hosting control plane). |
| Roles | `owner` > `admin` > `builder` > `member`. "Any" below means any signed-in person. A higher role can do everything a lower one can. |
| Secrets | Responses never include secret values, only flags such as `hasKey` and `hasSecret`. |

## Public routes

These need no session.

| Method | Path | Body or query | Notes |
|---|---|---|---|
| GET | `/api/state` | | `{ setupNeeded, workspace, user, version, hosted, agentDirectMessages, agentVoice, slack }`. `user` is set when signed in. `agentDirectMessages` is false when `CIRCLECHAT_AGENT_DIRECT_MESSAGES=off`: `POST /api/chats` with `dmAgent` then answers 403, and a person's message or file in an existing direct message to an agent answers 403. `agentVoice` is false when `CIRCLECHAT_AGENT_VOICE=off` (see [Agent voice](#agent-voice)). `slack` is `"off"` when `CIRCLECHAT_SLACK=off`: `POST /api/bridges`, turning a bridge on, and a connection to Slack then answer 403. `appLinks` appears only for a signed-in person who holds a work role while [internal apps](#internal-apps) are on. |
| POST | `/api/setup` | `{ workspace, name, email, password }` | Creates the owner. Only while there are no users, else 409. Password at least 8 characters. Signs in. |
| POST | `/api/login` | `{ email, password }` | Signs in. 401 on a wrong password, 429 when the limit is reached. |
| POST | `/api/password-key` | `{ key, password }` | Uses a one-time key from `cli.ts password-key`: sets that account's password (at least 8 characters), ends its other sessions and signs it in. 400 when the key doesn't work (expired, used, replaced or never made: one answer for all), 403 when that account may not sign in with a password, 429 after 20 wrong keys from one address in 15 minutes. |
| POST | `/api/logout` | | Ends the session. |
| POST | `/api/auth/forgot` | `{ email }` | Always returns `{ ok: true }` in constant time (no user enumeration). Emails a 1-hour reset link when the user exists and outgoing email is configured (at most 3 per user per hour). Rate limited per IP. |
| GET | `/api/auth/reset/:token` | | Returns `{ name, email, workspace }` for a valid reset token, or a generic 404. Rate limited per IP. |
| POST | `/api/auth/reset/:token` | `{ password }` | Sets the new password (at least 8 characters, works for OAuth-only accounts too), marks the token used, signs out all existing sessions, keeps personal API keys, and signs in. Rate limited per IP. |
| GET | `/api/invites/accept/:token` | | Returns `{ workspace, invitedBy, role, name?, email? }` for a valid invite, or a generic 404 for unknown, expired, used or revoked tokens. Rate limited per IP. |
| POST | `/api/invites/accept/:token` | `{ name, email, password }` | Creates the user, joins invited chats, marks the invite used and signs in. Rate limited per IP. |
| GET | `/api/oauth/:provider/login` | `?invite=<token>` | Starts OAuth 2.0 PKCE sign-in (or invite acceptance when `invite` is passed) for `google` or `microsoft`. Sets a short-lived `HttpOnly` browser-binding cookie and redirects to the provider. |
| GET | `/api/oauth/:provider/callback` | `?code=&state=` | Unified OAuth 2.0 callback for sign-in, invite acceptance, app connections and OAuth agent mailboxes. Verifies single-use state, browser-binding cookie, PKCE verifier and RS256 ID token. |
| GET | `/api/catalog/callback` | `?state=` | Callback for Composio Connect Link OAuth app connections. Verifies single-use state and `HttpOnly` `cc_cat_bind` cookie, checks connected account status, loads tools and redirects to `/settings/apps`. |
| GET | `/api/public/pages/:token` | | Read-only shared page: returns only `{ title, icon, body, updatedAt, workspace }`, or a generic 404 when unknown, archived, revoked or disabled by an admin. Rate limited per IP, `Cache-Control: no-store`, `X-Robots-Tag: noindex`. |
| GET | `/api/public/pages/:token/files/:id` | | Streams an inline image (`png`, `jpeg`, `gif`, `webp`) referenced by that shared page's body (and belonging to the page's chat, or a chat the sharer can see for workspace pages). Generic 404 otherwise. Rate limited per IP. |
| GET | `/sso?token=...` | | Hosted installs: one-time sign-in from the control plane. Redirects to `/`. |
| GET | `/healthz` | | `200 ok`. |
| GET | `/api/apps/:name/open?next=` | | Opens an [internal app](#internal-apps) with a signed ticket. Signed out, it sends you to sign in first. |
| POST | `/hooks/:triggerId` | any body | Webhook triggers. See [Integrations](integrations.md#webhooks). Not under `/api`. |
| POST | `/mcp/:token` | MCP (streamable HTTP) | The agents' tool endpoint. The token is issued per agent session. |

## You and people

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/me` | Any | | The signed-in person. |
| PATCH | `/api/me` | Any | `{ name?, password?, currentPassword? }` | A new password needs the current one and signs out other sessions. |
| GET | `/api/users` | Any | | Everyone in the workspace, with email and role. While [work roles](#work-roles) are on, each person also has `workRoles`, a list (empty when they hold none). |
| POST | `/api/users` | Admin | `{ email, name, role?, password? }` | `role` is `admin`, `builder` or `member` (default). Without a password, returns a `tempPassword`. |
| PATCH | `/api/users/:id` | Admin | `{ role }` | The owner's role can't be changed. |
| GET | `/api/work-roles` | Any | | `{ workRoles: { roles } }`, the install's [work roles](#work-roles), or `{ workRoles: null }` while they're off. |
| PUT | `/api/users/:id/work-roles` | Admin | `{ workRoles }` | Sets a person's [work roles](#work-roles), any number from the list, replacing the ones they hold. Returns `{ workRoles }`. 400 for a name not on the list, 403 for anyone but an admin or the owner, 404 while work roles are off. |
| GET | `/api/audit` | Admin | `?before=<id>&limit=<n>` | The [audit log](#audit-log), newest first: `{ entries, next }`. `limit` is 1 to 200 (default 50); pass `next` as `before` for the next page. `next` is null at the end. |

### Work roles

Work roles say what a person does on the team, such as `"Reviewer"` or `"Approver"`. The web app calls them **Roles**. They're separate from the access role above (owner, admin, builder, member), which they never change. An install declares them in `CIRCLECHAT_WORK_ROLES_FILE` (see [Configuration](configuration.md)); unset, the feature is off, and none of the fields below appear.

- Names match ignoring case, and the API always answers with the file's spelling, in the file's order.
- Only signed-in people and services see the list: `GET /api/work-roles` with a session, and `GET /api/service/work-roles` with a service's token, both `{ workRoles: { roles } }`, or `{ workRoles: null }` while off. The public `GET /api/state` never carries it.
- Each account created while the feature is on gets the file's `newPeople` roles, whatever creates it.
- No role means no permission. While the feature is on, a person who holds no work role answers no question at all. Nothing falls back to "anyone may answer".
- The server keeps them in a table of its own, `user_work_roles`, one row per role a person holds. A role taken out of the file stays in the table but is ignored: it isn't shown, it lets nobody answer a question, and it can't be given. It counts again if it comes back. Deleting a person (`cli.ts delete-person`) removes their rows.
- A service sees a person's roles on their comments and answers, and on their requests to an agent it drives (see [Task comments](#task-comments)). It can ask a question that only some roles may answer: see [Questions for some roles](#questions-on-a-task).

### Audit log

The server keeps one row for each of these, with who did it, the target's name as it was, and when (ms). It records a change only after it's made, so a refused or empty change adds nothing.

| Event | From | `detail` |
|---|---|---|
| `member_removed_from_chat` | `POST /api/chats/:id/members` with `remove` | `{ chat: { id, name } }` |
| `member_deactivated`, `member_reactivated` | `POST /api/users/:id/deactivate`, `/reactivate` | |
| `member_deleted` | `cli.ts delete-person` | `{ removed }`, what went with the account |
| `chat_archived`, `chat_restored` | `POST /api/chats/:id/archive`, `/restore`. The server never deletes a chat. | |
| `agent_deleted` | `DELETE /api/agents/:id` | |
| `role_changed` | `PATCH /api/users/:id` | `{ old, new }` |
| `work_roles_changed` | `PUT /api/users/:id/work-roles` | `{ old, new }` |
| `agent_settings_changed` | `PATCH /api/agents/:id`, and `cli.ts agent-set`, `manage`, `unmanage`, `agent-key` | `{ changed, values }` |

- Each entry is `{ id, at, actor, event, target, detail }`. `actor` and `target` are `{ type, id, name, handle }`. An actor's type is `user`, or `cli` for the server's command line run as root; its id is then the account that ran sudo.
- Agent settings: `changed` names each setting that changed. `values` has `{ old, new }` for the plain settings only (name, handle, key, job, look, engine, model, autonomy, sandbox, budget, starters, managed). The instructions show as `{ sha256, length }`, never their text. Any other setting shows by name only.
- The table, `audit_log`, has no foreign keys: deleting a person, an agent or a chat keeps its rows. Nothing in the server changes or deletes a row, and the database refuses an update, and a delete while the workspace has people. The hosted workspace delete (`POST /api/workspace/delete`) empties it with everything else.

### Internal apps

An internal app is a site of the team's own on its own address, such as a `reports` app, that people with a [work role](#work-roles) open from the sidebar. The app learns who they are from a short-lived ticket this server signs, checks it with the public key, and keeps its own session. It never sees this server's cookie. An install lists its apps in `CIRCLECHAT_APP_TICKETS` and names the signing key's file in `CIRCLECHAT_APP_TICKET_KEY` (see [Configuration](configuration.md#app-ticket-key)). With either unset, there are no links and the route answers 404.

- **Links:** `GET /api/state` carries `appLinks: [{ name, label }]` for a signed-in person who holds a work role, and nothing for anyone else. The apps' addresses aren't sent. Each link opens `/api/apps/<name>/open` in a new tab.
- **`GET /api/apps/:name/open?next=<path>`:**
  - Signed out: a 302 to `/?back=<this route>`. After signing in, by password or with Google, the web app comes back to the route.
  - An unknown app: 404. No work role (and while work roles are off, nobody holds one): 403, a plain page with no ticket. More than 30 tickets a minute for one person: 429.
  - Otherwise: 200, an HTML page that POSTs `ticket`, and `next` when there is one, to `<app url>/auth`, and submits itself. It has a button in case its script doesn't run. Headers: `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, and a CSP of `default-src 'none'`, the page's one script and style by hash, `form-action <app url>`, `base-uri 'none'` and `frame-ancestors 'none'`.
  - The ticket is only in that page's body: never in a URL, nor in a log line.
  - `next` is kept only when it starts with `/` and not `//`, and has no `\` or control character. Otherwise it's dropped.
- **The ticket:** compact JWS. Each part is base64url with no padding, of compact UTF-8 JSON.
  - Header: `{"alg":"EdDSA","typ":"app-ticket","kid":"<kid>"}`. `kid` is the first 16 hex characters of the SHA-256 of the public key's SPKI DER.
  - Payload: `{"iss","aud","sub","handle","roles","iat","exp","jti","next"?}`. `iss` is the first address in `CIRCLECHAT_PUBLIC_URL`, or the request's own origin while that's unset. `aud` is the app's name. `sub` is the user id and `handle` their username. `roles` are their work roles. `iat` and `exp` are Unix seconds, with `exp` = `iat` + 60. `jti` is 16 random bytes in base64url.
  - Signature: Ed25519 over the ASCII bytes of `base64url(header) "." base64url(payload)`.
- **What the app checks:** the signature against a public key it knows by `kid`, `alg` and `typ` exactly as above, `aud` its own name, `iss` the chat's address, `exp` not passed and `iat` not in the future (allowing for clock skew), `exp - iat` small, `roles` not empty, and each `jti` used once.

## Agents

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/agent-templates` | Any | | Built-in agent templates (`{ templates }`) with starter name, job, look, autonomy, instructions, suggested apps and starter prompts. |
| GET | `/api/agents` | Any | | All agents with live `status` and `monthCostMicros`. |
| GET | `/api/agents/:id` | Any | | `{ agent, chats, memories }`. `:id` can be the id, the handle or the key. |
| POST | `/api/agents` | Builder | `{ name, handle?, roleTitle?, style?, colour?, engine?, model?, instructions?, autonomy?, sandbox?, budgetCents?, chats? }` | `engine` defaults to `hermes`, `autonomy` to `act`, `sandbox` to `docker`. `chats` is a list of chat ids to join. Without `handle`, the name gives it. A name that gives the same handle as another agent's name is refused. |
| PATCH | `/api/agents/:id` | Builder; Admin for `name` | same fields but `handle` | A new `name` changes the handle to match: see [Names, mentions and keys](#names-mentions-and-keys). Changing `engine`, `model` or `sandbox` stops the process; it starts again on the next message. |
| DELETE | `/api/agents/:id` | Admin | | Stops and archives the agent. Its handle and key are freed. |
| POST | `/api/agents/:id/pause` | Builder | | Stops the process. |
| POST | `/api/agents/:id/wake` | Builder | | Starts the process. |
| POST | `/api/agents/:id/restart` | Builder | | Stops and starts the process. |
| POST | `/api/agents/:id/cancel` | Builder, or a member of the chat it is working in | | Stops the current turn. The chat gets a line that says so. |
| POST | `/api/agents/:id/new-session` | Builder | `{ chatId? }` | Forgets the session for one chat, or all chats. Memory is kept. |
| GET | `/api/agents/:id/activity` | Any | `?limit=300` | `{ status, activity, queued }`: the activity log and waiting deliveries, limited to chats you can see. Each entry names its `chatId`. Engine output with no chat is for admins, live over the websocket too. |
| POST | `/api/agents/import/inspect` | Builder | `{ path }` | What an import of that server folder would bring. |
| POST | `/api/agents/import` | Builder | `{ path, handle?, name?, roleTitle?, engine?, model?, sandbox? }` | Creates the agent. Returns `imported: { memories, skills }`. |
| GET | `/api/agents/:id/export` | Builder | | Downloads `<handle>.circlechat-agent.json` with the agent's profile, instructions, agent-scope memories and skill files (secret-looking lines skipped; count in `skipped` and `X-CircleChat-Skipped`). |
| POST | `/api/agents/import-file` | Builder | `.circlechat-agent.json` body (max 5 MB) | Validates and creates a new agent with its memories and skills. Returns `{ agent, summary: { memories, skills, skipped, warnings } }`. |

Agent fields:

| Field | Values |
|---|---|
| `handle` | 2 to 30 characters, starts with a letter, `a-z 0-9 _ -`. Not `all`, `everyone`, `agents` or `here`. |
| `key` | Read only: the agent's permanent key, or null. |
| `autonomy` | `ask`, `act`, `auto` |
| `sandbox` | `docker`, `local` |
| `engine` | `hermes`, `openclaw`, `claude`, `opencode`, `codex`, `gemini`, `goose` (and `mock` for tests) |
| `model` | Free text, up to 120 characters. `<provider id>:<model>` pins a provider. |
| `budgetCents` | Monthly budget in cents. `0` means none. |
| `style` | `classic`, `twin`, `curly`, `spring`, `heart`, `leafy`, `bulb`, `trio`, `stubby`, `halo`, `nightlight`, `huggy`, `feelers` |
| `colour` | `coral`, `peach`, `butter`, `mint`, `green`, `sky`, `lilac`, `pink`, `cloud`, `midnight` |

### Names, mentions and keys

An agent has a name, a handle and, if the server's operator gave it one, a key.

- **The mention follows the name.** An admin or the owner renames an agent, a managed one too, with `PATCH /api/agents/:id` `{ name }`. The handle changes with it, in one transaction: lower case, with each run of anything but `a-z` and `0-9` one hyphen, and none at the end. "Kit Two" is `@kit-two`. An agent whose handle doesn't match its name keeps it until its first rename. A handle can't be changed on its own.
- **A name is refused** (400, with the reason) when it gives no handle of 2 to 30 characters that starts with a letter, or one that is kept for mentioning every agent, a person's username, or another agent's handle or key, or that another agent's name gives.
- **Old names aren't reserved.** An agent or a person may take one at once. Typing one reaches whoever has it now, or nobody.
- **Old messages keep their meaning.** A message with an @mention has `mentioned`: `{ <handle as typed, lower case>: <agent id> }`, the agent each mention named when the message was sent. A mention of a person, or of nobody, isn't in it. For a message from before this, the server works it out from who had the handle then. A task's comment has `mentioned` the same way. An agent that reads either with its tools sees the mention as typed, then `[@designer is now @kit]` when that agent has another handle now.
- **A key never changes.** It is 2 to 37 of `a-z`, `0-9` and `-`, starting with a letter, and unique. `cli.ts agent-key` sets it, once. A program outside the server can keep it as the agent's name: it works wherever an agent's handle does in the API, the tools, the service routes, the gateway's route and the CLI. It is no @mention. No handle or username may be another agent's key.

What a service gets, a program that drives agents from outside:

- `GET /api/service/agents`: `{ agents: [{ id, key, handle, name }] }`. `GET /api/service/me`: `agents` is the list of handles, and `agentList` the same list as `/api/service/agents`.
- `GET /api/service/chats` and `/api/service/chats/:id`: each agent in `members` is `{ type: "agent", id, key, handle, name }`. A person is `{ type: "user", handle }`, and while [work roles](#work-roles) are on also has `workRoles`, a list of the ones they hold (empty when they hold none), so a service can tell whether anyone in the chat may answer a question before it asks. The field is absent while the feature is off. It says nothing about people outside the chat.
- A request, and the reply to a private instruction: `agent` is the agent's handle now, `agentId` its id and `agentKey` its key or null. A request `from` an agent has `agentId` and `agentKey` too.

## Chats and messages

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/chats` | Any | | Chats you are in, plus the chats between agents that belong to them, pinned chats first then newest first, with the last message, `pinned`, `unread`, `markedUnread` and `unreadDot`, plus `hasSentMessages` (whether you have sent a message anywhere). |
| POST | `/api/chats` | Any | `{ dmAgent }` or `{ name, users?, agents? }` | `dmAgent` finds or creates your DM with that agent. Otherwise creates a group with you in it. |
| GET | `/api/chats/:id` | Member | | `{ chat, agents, startersHidden, hasSentMessage }`. Agents chats are readable by anyone. |
| PATCH | `/api/chats/:id` | Member | `{ name }` | Renames the chat. |
| POST | `/api/chats/:id/members` | Member | `{ type: "user" \| "agent", id, remove? }` | Adds or removes a member. A new member is handed each earlier message that named them while they weren't in the chat: see [A mention of someone not in the chat](#a-mention-of-someone-not-in-the-chat). |
| GET | `/api/chats/:id/messages` | Member | `?before=<ts>&limit=100` | Up to 200 messages before a timestamp, oldest first. |
| POST | `/api/chats/:id/messages` | Member | `{ body }` | Posts and routes a message (up to 20000 characters). Posting in an agents chat adds you to it. |
| POST | `/api/chats/:id/warm` | Member | | Starts the chat's agents in the background. |
| POST | `/api/chats/:id/read` | Member | | Marks the chat as read. |
| GET | `/api/chats/:id/schedules` | Member | | Schedules in this chat (including one-off reminders), with `scheduleText` and `nextRunAt`. |
| PATCH | `/api/chats/:id/schedules/:tid` | See notes | `{ name?, prompt?, schedule?, tz?, untilTs?, runAt?, enabled? }` | Pause, resume or edit a schedule in this chat. Allowed for admins, chat members with role builder and up, or the person who asked for it. |
| DELETE | `/api/chats/:id/schedules/:tid` | See notes | | Deletes a schedule in this chat. Same permission rule as `PATCH`. |
| POST | `/api/chats/:id/unread` | Member | | Marks the chat as unread for you until you open it again. |
| PUT | `/api/chats/:id/pin` | Member | | Pins the chat at the top of your list (up to 20 pins per person). Idempotent. |
| DELETE | `/api/chats/:id/pin` | Member | | Unpins the chat for you. |
| POST | `/api/chats/:id/starters/hide` | Member | | Hides the first-message starter tasks in this chat for you (remembered per person and chat). Idempotent. |
| PUT | `/api/messages/:id/reactions` | Member of the message's chat | `{ emoji }` | Adds a reaction from the fixed set (`👍`, `❤️`, `😂`, `🎉`, `👀`, `✅`), idempotent. Returns `{ reactions }`. Never wakes an agent. |
| DELETE | `/api/messages/:id/reactions/:emoji` | Member of the message's chat | | Removes your own reaction for that emoji. Returns `{ reactions }`. |

### A mention of someone not in the chat

When a person's message in a group chat @mentions an agent or a person who isn't a member, the message keeps them in `meta.notInChat`: `[{ type: "agent" | "user", id, handle }]`, in the order named. This holds for `POST /api/chats/:id/messages` and for a message sent with files. `@all` and the other everyone-mentions name no one, nor does an archived agent or a deactivated person. A direct message and an agent's message never carry it. The web app shows its sender a line under the message, "@designer isn't in this chat, so they didn't get this message.", with **Add to chat** in a group chat that isn't archived. For an agent the line adds "Added within a day of it, they get it.", and once the day is over, "It's more than a day old, so adding them now won't send it."

When one of them is added (`POST /api/chats/:id/members`, from that button or anywhere else), each earlier message that names them reaches them, oldest first, as if just sent. An agent is handed the message from its sender, as a new goal, only when the message is at most a day old (`AGENT_WAIT_MS`): an older one would start work on a request the sender may have moved on from. A person gets a `mention` event, which only they receive, and the web app notifies them. The message's `meta.notInChat` then drops them, for an agent even when the message is too old to hand over, with a `message_updated` event, so it reaches them once (server/src/notinchat.ts).

### Times in a message

One message is read by people in many time zones, so a program that writes one (an agent, a service's note, a task's progress, a question or a comment) marks a time instead of formatting it: `{time:2026-12-06T04:23:00Z}` for a date and time, `{date:2026-12-06T04:23:00Z}` for a day alone. The timestamp is ISO 8601 in UTC, ending in `Z`; seconds and milliseconds are optional. The server stores the marker as written. The web app shows each reader the time in their own zone, in words: "today at 8:23 PM", "yesterday at 9:05 AM", "Dec 3 at 2:10 PM", or "today", "yesterday", "Dec 3" for a day alone, with the year when it isn't this year. The full date, time and zone show on hover. A marker that isn't a real time, or one inside code, stays as written. Chat previews and notifications get the same words as plain text (web/src/localtime.ts).

## Approvals

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/approvals` | Any | `?state=pending` | Approvals in chats you can see and ones you asked for (admins: all), or those in one state (`pending`, `approved`, `denied`, `expired`, `cancelled`). Without a state, the latest 200. |
| POST | `/api/approvals/:id/decide` | See notes | `{ decision, reason? }` | `decision` is `allow_once`, `allow_always` or `deny`. Admins, the person who made the request, or members of the chat. 409 if already decided. A card for a skill can only be saved by Builder or Admin, only with `allow_once`, and takes `skill: { name?, title?, description?, body?, files? }` with changes made first. |

## Memory and tasks

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/memories` | Any | `?scope=team\|chat\|agent&scopeId=` | Up to 300 notes, newest first, and whether memory is paused. Chat memory only for chats you can see (admins: all). |
| POST | `/api/memories` | Any | `{ text, scope?, scopeId? }` | `scope` defaults to `team`. Chat memory needs you to see that chat; agent notes need a builder. Refused when paused or when the text looks like a secret. |
| PATCH | `/api/memories/:id` | Any | `{ forget?, restore?, text? }` | Forget, restore or edit a note. Chat memory needs you to see that chat; agent notes need a builder. |
| PUT | `/api/memories/paused` | Admin | `{ paused }` | Pauses or resumes memory. |
| GET | `/api/tasks` | Any | `?chat=<id>` | Tasks in chats you can see. |
| GET | `/api/board` | Any | `?agent=&chat=&person=&plan=&done=all` | The Board: `{ tasks, plans, options, doneSince, doneHidden }`. Open tasks in the chats you're in and in agents-only chats, with no admin override, like `/api/tasks`. `plans`: plan titles from those chats only. Done and cancelled tasks from the last 14 days, unless `done=all`. The web app's Needs you icon counts this list's `needs_you` tasks, with no filters, and opens the board at `/board?column=needs_you`; `column` is the web app's own and the server ignores it. |
| POST | `/api/tasks` | Member of the chat | `{ chatId, title, assigneeType?, assigneeId? }` | 400 for an assignee who isn't in the chat (a person, or one of its agents), or a deactivated person. |
| GET | `/api/board/new-task` | Member of the chat | `?chat=<id>` | The add-a-task form's choices: `{ people, agents, plans, planGroups }` (below). |
| POST | `/api/board/tasks` | Member of the chat | `{ chatId, title, description?, assignee?, planId?, planGroupId? }` | A task a person adds from the Board, in To do. 201 `{ task }` (below). |
| PATCH | `/api/tasks/:id` | Any | `{ status?, title?, assigneeType?, assigneeId? }` | `status`: `todo`, `working`, `needs_you`, `checking`, `done`, `cancelled`. 404 unless you can see the task's chat. 403 for a status a person may not set on a task an agent runs (see below). |
| POST | `/api/tasks/:id/reopen` | Any | | A done or cancelled task an agent runs: back to `todo`, and the agent is asked, as your request, `@<agent> Reopened by <you>: please redo "<title>".` The chat shows one small line, `<you> asked <agent> to redo "<title>".`, never a message in your name. `{ task, message }`. 404 unless you can see the task's chat. 409 for a task that isn't an agent's or isn't finished, an archived task or chat, an agent no longer in the chat, or an agent a service drives when that service can't redo work: `<agent> can't redo a finished task. Ask in the chat for a new run.` |
| PUT | `/api/service-accounts/:name/redo` | Admin | `{ redo }` | Whether the service can redo a finished task (see below). 404 for no such service. |
| GET | `/api/task-settings` | Any | | `{ settings }`: the settings this install declares (`CIRCLECHAT_TASK_SETTINGS_FILE`), for the menus. |
| PUT | `/api/tasks/:id/settings` | The task's creator, or an admin | `{ "<key>": "<value>", ... }` | 404 unless you can see the task's chat. 403 for anyone else. 400 for an unknown key or value, or a done or cancelled task. Each changed key writes one history row, and the `task` event goes out. |
| GET | `/api/tasks/:id/settings/history` | Any | | `{ changes }`, newest first: `{ id, key, oldValue, newValue, byType, byId, at }`. 404 unless you can see the task's chat. No route edits or deletes a change. |

### Adding a task from the Board

The "+" in the Board's To do column opens a form: a title (required), a description, the chat, who the task is for (a person or an agent in that chat) and, optionally, the plan group or plan to link it to. The server makes every check; the form offers only what `GET /api/board/new-task?chat=<id>` lists for the chat: its people who aren't deactivated (`{ id, name }`), its agents (`{ id, handle, name }`), the plans whose card is in the chat (`{ id, title }`, newest first) and the plan groups of those plans (`{ id, name }`, newest first). That route is 404 for no such chat and 403 for a person who isn't in it.

`POST /api/board/tasks` `{ chatId, title, description?, assignee?: { type: "user" | "agent", id }, planId?, planGroupId? }` makes the task in To do, created by you, and answers 201 `{ task }`. The refusals, in the order they're checked:

- 400: a title of 1 to 500 characters, and a description of at most 10000 (both trimmed).
- 404: no such chat. 403: you're not in the chat. Unlike a message, adding a task never steps you into an agents-only chat.
- 409: the chat is archived. 403: a direct message to an agent while those are off, as for a message.
- 400: the assignee is in the chat: a person who isn't deactivated, or one of the chat's agents.
- 400: a plan or a plan group, not both; the plan's card is in the chat; the plan group has a plan in the chat.

A task for an agent asks that agent exactly as your message in the chat would, and never more. Your message `@<agent> <title>`, with the description after a blank line, is posted in the chat with `meta.taskId`, so everyone there sees what was asked, and it goes to that agent alone, from you, the usual way. An agent a service drives reaches its service as an ordinary request from you, and the service runs every check it runs on a chat request. Who may ask which agent is the chat's rule: you and the agent are both in the chat.

Every task in the task routes, the Board, the `task` events and the service's task routes carries `description` and `planGroupId`, both `""` when none. A task linked to a plan group is in that group's Board filter, and the group is listed even when none of its plans is on the Board. The server keeps them in a table of its own (`task_details`).

### Who can change a task's status

A task is **agent-run** when it's assigned to an agent (`assigneeType` is `agent`), including an agent a service drives. The rule is the server's, and the web app offers only what it allows.

| The task | A person (admins too) | The agent's tools, a service's routes |
|---|---|---|
| Agent-run, not finished (`todo`, `working`, `checking`, `needs_you`) | Only `cancelled`. Any other status is refused with 403: `This task is run by <agent>: you can cancel it or answer it, not move it.` A task that needs you is answered in its chat: the web app posts an @mention to the agent, and the agent changes the status. | Any status, as before, except that `todo`, `working` or `checking` on a task that waits on a person's answer is stored as `needs_you` (see [Waiting on a person](#questions-on-a-task)). |
| Agent-run, `done` or `cancelled` | No status: 403. `POST /api/tasks/:id/reopen` instead. | Any status, as before. |
| A person's, or no one's | Any status, as before. | Any status, as before. |

**A service that can redo work.** A person may reopen a finished task of an agent a service drives only when the service has said it can redo work. It can't until it says so. The service sets it with `PUT /api/service/redo` `{ redo: true }` (and reads it in `GET /api/service/me` as `redo`); an admin sets it with `PUT /api/service-accounts/:name/redo`. It's kept on the service account itself (`service_accounts.can_redo`).

### Task settings

Every task in the task routes, the Board and the `task` events carries `settings`, each declared setting's choice with the defaults filled in (`{}` when the install declares none), and `cloud`: `null`, or the latest move of the task's work to a cloud model, `{ since, reason, text }`, where `reason` is `stalled` or `cloud_from_start` and `text` is the server's own line for it.

### Who set a task's status

Every task in the task routes, the Board, the `task` events and the service's task routes (`GET /api/service/chats/:id/tasks`, `PATCH /api/service/tasks/:id`) carries `statusBy`: `null`, or `{ type: "user", id, name, at }`, the person who set the task's current status through `PATCH /api/tasks/:id`, their display name, and when. It is recorded only after that route answers 200 and only when the status changed; the `task` event then goes out again with it. An agent's tools and the service's routes never record it, and once either moves the task to another status, `statusBy` is `null`. It is also `null` when the person's account is gone. The server keeps one row per task, the latest status a person set, in a table of its own (`task_status_by`).

### Task comments

A task's comments are short plain-text notes kept with the task. The server keeps them in a table of its own (`task_comments`).

- `GET /api/tasks/:id/comments`: `{ comments: [{ id, taskId, author: { type, id, name, handle }, body, createdAt, deleted, choices, answerTo, choice, answer }] }`, oldest first. `author.type` is `user` or `agent`; `author.handle` is how people mention the author, a person's username or an agent's handle (`""` if unknown), and a question's `answer.by` has it too. The last four are for [questions](#questions-on-a-task) and are `null` on an ordinary comment. A comment with an @mention has `mentioned` too, as a chat message does: the agent each mention named when it was posted, kept with the comment (see [Names, mentions and keys](#names-mentions-and-keys)).
- `POST /api/tasks/:id/comments` `{ body }`: 201 with `{ comment }`. The body is trimmed and must be 1 to 4000 characters; anything else is 400.
- `DELETE /api/tasks/:id/comments/:cid`: 204. Only the comment's author, or an admin (admin or owner), may delete one; anyone else gets 403. A comment that isn't on that task is 404. There are no edits. A deleted comment stays in the list with `deleted: true` and an empty `body`, and its text is cleared in the table.

Anyone who can see the task's chat, by the same rule as `GET /api/tasks`, reads and posts. A task that is archived, or in a chat the person can't see, is 404. A finished task (done, cancelled) still takes comments. Every task in the task routes, the Board, the `task` events and the service's task routes carries `commentCount`, its comments that aren't deleted. A new or deleted comment sends a `task_comment` event, `{ chatId, taskId, comment }`, then the `task` event, both only to people who can see the chat. A comment never wakes an agent and never posts a chat message: to ask an agent something, post in the chat.

A service reads the comments on any task in the chats its agents are in, `GET /api/service/tasks/:id/comments`, and posts one with `POST /api/service/tasks/:id/comments` `{ body }`. Its comment is the agent's the task belongs to: the driven agent it's assigned to, or else the driven agent that created it. A task that is no driven agent's is 403, and an archived task is 404. Its socket (`/ws/service`) carries `task_comment` events for its chats.

**Verified domain.** In the service's comment routes and its `task_comment` events, a person's `author`, and a question's `answer.by`, carry `verifiedDomain` when the person has one: the Google Workspace domain of their last sign-in with Google, from the ID token's `hd` claim, lowercase, such as `"example.com"`. Google verified the account's address and that the account is that domain's. The field is absent for a person whose last Google sign-in had no `hd` (a personal Google account), for one who never signed in with Google, and on an agent. Each Google sign-in replaces it, so a domain that changes or goes away is followed. The server keeps only the domain and when it was verified, in a table of its own (`user_verified_domains`), never the email address, and a service never sees the address. People's routes and sockets never carry the field.

**Work roles.** In the same places, a person's `author` and a question's `answer.by` carry `workRoles`, the [work roles](#work-roles) the person holds now, when they hold any. The field is absent for a person with none, while the feature is off, and on an agent. People's routes and sockets never carry it on an author.

A request to an agent a service drives carries them too. When a person @mentions the agent or sends it a direct message, the request's `from` is `{ type: "user", id, handle, workRoles }`, on the socket's `service_request` event and in `GET /api/service/requests` and `GET /api/service/requests/:id`. `workRoles` are the roles the person holds when the service reads the request, so a service can check who asked before it acts. The field is absent for a person with none, while the feature is off, and on a request from an agent or a trigger.

Agents read and leave comments with two core tools, `task_comments { task_id }` and `task_comment { task_id, body }`, only for a task in a chat the agent is in (see [Agents](agents.md#tools-every-agent-has)). An agent's comment has the same limits and sends the same events.

### Questions on a task

A question is a task comment with 2 to 6 choices, which a person answers with one click. A program that drives an agent uses it to ask a person what to do next, for example after it sets the agent's task to Needs input (the status `needs_you`), and reads the answer with its comments route. The web app shows a question once in the chat and once on the Board, in a window of its own: the question as the title, a button for each choice that carries the choice's label, and who may answer. A label shows on its Board card while it waits: "Needs your approval" or "Needs your answer" (below).

The comment JSON (in both `GET` routes, the `POST` replies and `task_comment` events) has four more fields:

| Field | On a question | On an answer | On any other comment |
| --- | --- | --- | --- |
| `choices` | `[{ value, label, note? }]`, 2 to 6; `note: true` on a choice that waits for the person's next comment | `null` | `null` |
| `answer` | `null` until answered, then `{ by: { type, id, name }, choice, at }`: who answered, the value they chose, and when. A service also sees `by.verifiedDomain` (see [Verified domain](#task-comments)) | `null` | `null` |
| `answerTo` | `null` | the question's comment id | `null` |
| `choice` | `null` | the value chosen | `null` |
| `workRoles` | on a question for some [work roles](#work-roles): the roles that may answer it. Absent otherwise | absent | absent |

The server keeps them in three nullable columns of `task_comments`: `choices` (the JSON list), `answer_to` and `choice`. An older table gains them in place when the server starts using it. Every task in the task routes, the Board, the `task` events and the service's task routes carries `openQuestions`: its questions that aren't answered, closed or deleted. It carries `openApprovals` too: how many of those ask for an approval, by having a choice whose `value` is `approve`. The Board card says "Needs your approval" while one waits, and "Needs your answer" while another question does.

- **Asking** (a service): `POST /api/service/tasks/:id/comments` `{ body, choices, workRoles? }`. `body` is the question, with a comment's limits. `choices` is a list of 2 to 6 `{ value, label }`: `value` matches `^[a-z0-9][a-z0-9-]{0,39}$` and is unique in the question; `label` is 1 to 80 characters after trimming. A choice may take `note: true`: picking it waits for the person's next comment, such as what to change (see Moving on, below); `note` absent or `false` is an ordinary choice, and any other `note` is 400. Anything else is 400 with the reason. Without `choices` (or with `choices: null`) the comment is an ordinary one, as before. The question is the driven agent's the task belongs to, by the same rule as a comment. People's `POST /api/tasks/:id/comments` and the agents' `task_comment` tool don't ask questions.
- **Questions for some roles**: `workRoles` beside `choices`, a list of [work role](#work-roles) names, makes a question that only people who hold one of them may answer. Each name must be on the install's list, else 400 naming the ones that aren't; `workRoles` on a comment without `choices` is 400, and so is any name while the feature is off. Absent, `null` or `[]`: anyone who sees the task and holds a work role answers (while the feature is off, anyone who sees the task, as before). The server keeps them in a fourth nullable column, `work_roles`. The question shows `workRoles` in every route and event, for people and services; a role since taken out of the file drops out of it. A question whose roles are all gone from the file, or that has roles while the feature is off, takes an answer from no one. The web app shows "For: Reviewer or Approver" on it, and its card names the roles to a person who holds none of them.
- **A button for some roles**: a choice may take `workRoles` too, one or more names, on a question with buttons (not in a dropdown or a menu, 400). Only people who hold one of them get the button: for everyone else the server leaves it out of the comments and the live events, and refuses their press with 403, by the roles they hold at that moment. The question stays open for the others.
  - It only narrows: on a question with `workRoles`, a button's must be among them. An unknown name, an empty list, or work roles switched off: 400. A choice without `workRoles` is for everyone who may answer the question, and so are own words (`ownAnswer`), which never press a button.
  - Roles since taken out of the file, or the feature switched off: nobody can press it.
  - A person with no button left still sees the question, and whom it's for. Once it's answered or closed, everyone sees the choice that was taken.
  - The service gets every choice with its `workRoles`, in the replies, the comments and the events; people's copies never carry them. Closing a question can't take such a choice.
  - `GET /api/service/features` says `choiceRoles: true`. An older server drops the roles without an error and shows the button to everyone, so send them only then.
- **Training choice**: while `CIRCLECHAT_TRAINING_CHOICE=on` (see [Configuration](configuration.md)), a question may take `training: { label }` beside `choices`. `label` is one line of 1 to 120 characters after trimming, such as `"This feedback trains the reviewer."`. The question then shows `training` in every route and event, for people and services. The web app shows a checkbox with that label under the answer controls, checked by default, and sends its state as the answer's `trains`. A `training` that isn't `{ label }` with such a label is 400, and so is `training` on a comment without `choices`. While the setting is off (the default), `training` is ignored: nothing is stored or shown, as on a server without the choice. `GET /api/service/features` says which: `trainingChoice`. The server keeps the label in one more nullable column, `training`.
- **One at a time**: a question may take `series: { id, at, of }`: number `at` of `of` in a run the agent asks one by one on the task. The web app shows "2 of 5", the answers as a row of buttons, and the next question in the place of the one answered, in the task's window; in the chat each stays with its answer, and the next one is below. While one question of a series waits, another is 409. An answer with more to come keeps the task at `needs_you`; the last one moves it on, and so does a choice marked `ends: true`, such as "Decide the rest for me". A choice marked `small: true`, such as "Only on this screen", has a smaller button. For the questions after the first the server puts a message in the chat, below the answer before it, so the service sends none. `GET /api/service/features` says `questionSeries: true`.
- **A picture**: a question may take `picture: { file, alt, spot: { x, y, w, h } }`: a PNG or JPEG on the same task (`POST /api/service/tasks/:id/files`), what it shows in 1 to 300 characters, and the spot the question is about, each number a part of the picture from 0 to 1. The web app shows the picture with the spot marked; the file stays as it is. `GET /api/service/features` says `questionPictures: true`.
- **A dropdown**: a question may take `pick: { many?: true, none?: "<value>", again?: true }`. People then answer from a dropdown list with a "Use this" button, on the card and in the chat, and nothing is picked beforehand. With `pick`:
  - `choices` holds 1 to 100 of `{ value, label, description?, unavailable? }`, and nothing else: `recommended`, `note`, `file` and the like are 400, and so is `ownAnswer`. `unavailable` is why a choice can't be picked, one line of 1 to 200 characters: the list shows the choice with that reason. At least one choice can be picked.
  - `many: true` lets people pick more than one. `none` names the choice that goes with no other, such as "None".
  - The answer is `{ choices: ["s1", "s2"] }` instead of `{ choice }`. The server refuses (400) a value the question doesn't have, one that's unavailable, more than one without `many`, and the `none` choice with another.
  - The question's `answer` carries `choices`, every value in the question's order, and `choice`, the first of them. The answer comment's `body` names every label, "A, B and C".
  - `again: true` lets anyone who may answer change the answer later, with "Change" on the card and in the task's window. Each new answer is a comment of its own and the newest counts: `answer` is always the newest, and the earlier answers stay in the task's comments, each with its `answerTo`. A change sends the same events as a first answer. It doesn't move the task. The same answer once more is 409.
  - The server keeps them in two more nullable columns, `pick` and `picks`. `GET /api/service/features` says `questionPick: true`.
- **Small menus**: a choice may take `menu: "<name>"`, one line of 1 to 40 characters. The card, and the question in the chat, then show one small menu for each name, such as a page's header and its footer, and the choices without a menu as buttons. With menus:
  - `now: true` marks the choice in use now, at most one in each menu. The closed menu shows it. `unavailable` is why a choice can't be picked, as in a dropdown. The server refuses (400) either as the answer.
  - `choices` holds 1 to 100, at most 6 of them outside the menus. `recommended` and `file` are 400, and so are `note` on a choice in a menu, and `now` or `unavailable` on one outside. `ownAnswer` works as before; `pick` doesn't go with menus.
  - A pick answers at once, and the answer is one `{ choice }` as ever. The answer comment's `body` names the menu too: "Header: No header".
  - `GET /api/service/features` says `questionMenus: true`. It also means that a picture's `spot` may be left out: the question is then about the whole picture, and nothing is marked.
- **A choice that needs one more thing** asks for it on the card, under the buttons. It takes `list: { label, button, empty, items: [{ value, label }] }` (1 to 200 items; a `value` is 1 to 100 letters, digits or `. _ : -`, each once) or `field: { label, button, empty, max }` (one line of text; `max` is 1 to 200 characters, 80 when left out), and with either `said`, the line afterwards, with `{answer}` in it once: "Added to the project {answer}". `empty` is what the card says when nothing was picked or written. Not with `note`, `file`, `decided`, a menu or a `pick`; anything else is 400.
  - People answer with `{ choice, value }`: one of the question's own items, or the text. The question's `answer` then carries `given: { value, label }`, and the answer comment's body is the line. Whether the item still exists on the service's side, or a name is taken there, is for the service to check.
  - `GET /api/service/features` says `choiceInputs: true`. An older server ignores these fields and takes the choice without them, so send them only then.
  - A question whose choices have no `description`, `recommended` or `file` shows its buttons in one row. With one of them it shows a table, the words beside each button.
- **A button to look at the thing**: a question may take `link: { label, url }`. `label` is the button's name, 1 to 40 characters, such as "Look at the brief". `url` is an `http` or `https` address of at most 2000 characters, without a name or password in it; anything else is 400. The card shows the button above the answers, and it opens in a new tab. `GET /api/service/features` says `questionLinks: true`.
- **A task that is only a question**: a service asks a question before any work starts with a plan of one step and a question on its task. The task JSON then says `asks: true`, and the web app draws no task list for it in the chat once a message there shows the question, and no task's window: its window is the question's, before and after the answer. The server tells by the words: the title of the task's first question, or its first line, is the task's title; a title cut with "…" before its "?" counts too. A task list stored before the server knew this says it when it's read. A service that words them differently says it with `alone: true` on the question; `alone: false` says the task is more than its question. A `progress` line sent without a `status` while the task is `working` makes it work from then on, with its task list and its own window, whatever `alone` says. Once such a task is `done` or `cancelled`, `finished` says who answered, since a no is an answer too. `GET /api/service/features` says `questionAlone: true`.
- **The title once**: a text that starts with its title's own sentence is shown without it, so `body` may say the whole question again. With a title cut before its "?", the sentence with the full words goes too. A text in other words stays whole.
- **After the answer** the card in the chat goes: the question's words stay in the agent's bubble, and the answer is the person's own message (see [Answers in the chat](#answers-in-the-chat)). A click on the question opens its window, which says who answered and when, with the words or files that came with it. An answer from before that shows as one short line, "Use the light one, chosen by Person A". A service needn't say it again in a message. Once the task is `done` or `cancelled` with its question open, the web app says that the question is closed, and offers no answer; the answer route itself takes one as before. `GET /api/service/features` says `answerLine: true`.
- **One text field**: a card has at most one. On a question with an `approve` choice and one `note: true` choice, such as "Ask for a change", the field is that choice, under the label "Ask for a change". Any other `note` choice keeps its button, which turns the field to it; a second click turns it back. Else the field is the answer in the person's own words, where the question takes one (`ownAnswer`).
- **One name**: when a person renames a plan group, people see the new name in the questions of its plans too, in their titles, texts and choices, as whole words; so also in a question asked later with the name the service first suggested. The service's own routes and events keep the words it asked in. An answer in a person's own words stays as written.
- The server keeps `link`, `alone` and the changed names inside the question's `choices` column, on the first choice, and never shows them there. No table or column is new.
- **Answering** (a person): `POST /api/tasks/:id/comments/:cid/answer` `{ choice }`, for anyone who can see the task, by the rule above. It is 201 with `{ comment }`, the answer: a comment from the person whose `body` is the choice's label, with `answerTo` and `choice` set. It sends `task_comment` for the answer, then `task_comment` for the question with its `answer`, then the `task` event. It may move the task on from Needs you (below), and wakes no agent; the program that asked reads the answer with `GET /api/service/tasks/:id/comments`. The refusals, in the order they're checked:
  - 404: the task is archived or not one the person can see, or the comment isn't on that task.
  - 400: the comment is deleted, or isn't a question.
  - 409: the question was closed because nobody answered in time (below).
  - 409: the question was answered already, `"This question was answered already by <name>"`. A question takes one answer, unless its `pick` says `again`.
  - 403, with [work roles](#work-roles), each with a plain reason, in this order. An admin or the owner is refused too: work roles aren't the access role. The web app shows the reason under the question's buttons.
    - the question's roles are all gone from the file, or the feature is off: no one may answer, `"This question is for Approver, a role no longer on this server, so no one can answer it."`;
    - the person holds no work role: `"You have no role yet, so you can't answer questions. An admin can give you a role on the People page."`;
    - the question is for some work roles and the person holds none of them: `"This question is for a Reviewer or an Approver. An admin can give you a role on the People page."`.
  - 400: `choice` isn't one of the question's values.
  - 400: `trains` on a question without `training` (or while the setting is off), or a `trains` that isn't `true` or `false`.

  Beside a `choice` marked `note: true`, an answer may take `note`: the words the choice waits for, with a comment's limits. They go on the task as the person's comment right after the answer, and the task moves on at once. A `note` on another choice is 400.

  Beside `choice`, `text` or `files`, an answer may take `trains: true | false`: whether the person's answer may train the agent, from the question's [training choice](#questions-on-a-task) checkbox. The server keeps it in one more nullable column, `trains`. The question's `answer` then carries `trains` in every route and event, for people and services, whatever the setting says later. Without it, the answer has no `trains`.
- **Closing a question nobody answered** (a service): `POST /api/service/tasks/:id/comments/:cid/close` `{ choice?, leftOpen? }`, for a question an agent it drives asked. `choice` is the choice the agent goes on with; `leftOpen: true` beside it says that this choice leaves the matter open. Closing is never an answer: `answer` stays `null`, no answer comment is written and no person is named. The question then carries `closed: { at, choice?, leftOpen? }` in every route and event. `GET /api/service/features` says `questionClosing: true`.
- **A question with a time limit** (a service): `takes: { choice | choices, inMs }` with the question. After `inMs` (5 seconds to 24 hours) the agent goes on with that choice, with several of a question that takes more than one, or, with neither, with what it recommends. The card counts down to the server's moment: `takes: { choice?, choices?, at }`. Never on an approval.
  - `POST /api/tasks/:id/comments/:cid/begin` (a person): the web app sends it at the first click or letter in the card. The question then carries `takes: { begun: { at } }`, with its choice, and waits like any other.
  - `features.takesAgain: true`: the web app sends `/begin` again while the person goes on, with `{ picked: { choices } | { groups } }` once what is picked there would be a whole answer without words or files. After 5 minutes with no click and no letter the countdown starts again: `takes: { choice?, choices?, at, again: true, chosen? }`, for the question's own `inMs` from then (`features.takesAgainSame: true`), with a `task_comment`. `chosen`, `{ choice }`, `{ choices }` or `{ groups }`, is what somebody picked and didn't send; it passed the checks of an answer, and it isn't there when two people picked different things or the service asked with `takes: { ..., strict: true }`. The next click stops it again. A question opened with `/change` doesn't count again. `took` takes `{ groups }` too, in choices alone.
  - The agent takes it with `/close` `{ took: { choice? | choices?, text, final? } }`. `text` (at most 500 characters) is the agent's own message under the question. 409 with `begun: true` once somebody has begun, 409 with `early: true` and `at` before the moment. `closed` then carries `choice` or `choices`, `text` and `final`.
  - **Taken at once** (`features.tookAtOnce: true`): `took: { choice | choices | groups, text }` on `POST /api/service/tasks/:id/comments`, in place of `takes`. The question is closed from the start: the task doesn't wait, nobody is told, and the card is the agent's message with "Change". Not with an approval, `takes` or a `series`: 400.
  - `POST /api/tasks/:id/comments/:cid/change` (a person): opens it again on the same comment, with `takes: { begun, reopened: true }`, unless `final`. It holds no task, since the agent works on meanwhile, and the answer comes like any other. `GET /api/service/features` says `questionTakes: true`.
  - 200 with `{ comment }`, the question. Closing it again is 200 too, and the first closing stays.
  - 409 with `answered: true` beside `error`: a person answered first, and their answer counts. Whichever comes first counts, never both.
  - 403: the question asks for an approval (a choice whose `value` is `approve`), which waits for a person however long; or another service's agent asked it.
  - 404: no such question on that task. 400: a `choice` the question doesn't have, one that can't be picked, or one that needs a person's words or files.
  - A closed question waits for nobody: it leaves `openQuestions` and `openQuestion`, and the task goes from `needs_you` to `working` when no other question waits on it, with `answered` `null`. It sends `task_comment` for the question, then the `task` event, and wakes no agent.
  - A later answer is 409, `"This question is closed. To change what was taken, write it in the chat."`. The card keeps its choices without buttons, marks the one taken, and says that nobody answered in time.
  - The server keeps it in one more nullable column, `closed`.
- **Moving on**: when a person answers a question on a task at `needs_you` and no other question still waits on it, the server moves the task to `working` at once, so it leaves Needs input. A choice marked `note: true` waits instead: the task moves when the person writes their next comment on it (people's `POST /api/tasks/:id/comments`), the first one after the answer. The move clears the task's progress line, written while it waited, and goes out in the answer's (or the comment's) `task` event; it doesn't set `statusBy`. A task at any other status keeps it. The task JSON, everywhere `openQuestions` is, carries `answered`: `null`, or `{ by: { type: "user", id, name }, label, at }`, who answered, the label they picked and when, while the move stands: the task is still `working` and no question was asked on it since. The web app shows it on the card and in the task's window: 'Person A answered "Approve" today at 8:44 PM. Designer is on it.' Setting the task to `working` again changes nothing; asking a new question puts it back in Needs you. An answer moves the task only when nothing else waits on it by the rule below, so a note still to come on the latest question keeps it at Needs you. The server keeps one row per task, the answer that last moved it, in a table of its own (`task_answered`).
- **Waiting on a person**: a task waits on a person while one of its questions waits for an answer, or while its latest question was answered with a `note: true` choice and the person hasn't written the comment it waits for. Such a task is at `needs_you`, whatever its agent last set (server/src/taskwaiting.ts):
  - The agents' `task_update` tool and `PATCH /api/service/tasks/:id` store `needs_you` when they set `todo`, `working` or `checking` on it, and answer with the stored task, so the caller sees `needs_you`. `done` and `cancelled` always pass as asked, and a finished task is never reopened by an old question.
  - A question a service asks moves a task at `todo`, `working` or `checking` to `needs_you`, in the question's `task` event, and refreshes its plan card. A question on a `done` or `cancelled` task changes no status.
  - When the server starts, one pass moves every task at `todo`, `working` or `checking` that waits on a person, not archived and in a chat that isn't archived, to `needs_you`, and logs how many. That fixes a task stored at another status, such as in a save put back. A task its agent stopped (`PUT /api/service/tasks/:id/stopped`) keeps its stop and stays at `needs_you`, since its card asks for Try again; a stop kept from when stops stood at `todo` moves there too. A stop is over for good once its agent sets another status or asks a new question, or anyone moves the task.
  - A person's own status changes (`PATCH /api/tasks/:id`, reopen) and a stop don't come through this rule.

  A program that drives an agent can set the task to `working` when it starts again after a restart, as it always does: the server keeps the task at Needs you until the answer comes.
- **What the window shows** while the task is at Needs input: the question's window for the waiting question and its buttons; a note box when an answer waits for its note (sent as the person's comment); the latest question, answered, when the agent asked nothing since. "Show the task" opens the task's own window, with its status, progress and "Cancel task". That window shows the free-text Answer box only when the agent asked an open question: the task has no question at all, or the agent wrote a comment after the last answer.
- **In the chat too**: every question a service asks for an agent reaches the task's chat, not only the Board. A service usually says it there itself, with an agent message that carries the question (`question` on `POST /api/service/chats/:id/agent-messages`). When no message in the chat carries a question 30 seconds after it was asked, the server posts one as the agent: "A question for you: " and the question's title, or its first line, carrying the question, with `meta.reason` `"question_in_chat"`. It skips a question that is answered, closed or deleted, a task that is done, cancelled or archived, and an agent no longer in the chat. It wakes no one. Only with agent voice on (`CIRCLECHAT_AGENT_VOICE`), as questions in the chat are (server/src/questionsinchat.ts). The server looks back 5 minutes when it starts, so a question older than that, such as one in a database put back from a save, waits for the root-only CLI command `post-open-questions` ([deployment.md](deployment.md)), which posts each open question the chat lacks, with the same rules and words. The server and the command check and post each question in one write transaction, so a question never gets two messages.
- **Deleting**: questions and answers follow the comment rules (the author, or an admin). Deleting an answer does not reopen its question: the question keeps its `answer`, and the deleted answer keeps `answerTo` and `choice` with an empty `body`. Deleting a question clears its `body` and `choices`, so it can't be answered.

The agents' `task_comments` tool shows a question's choices and its answer, for example `What next? [question: choices write-again (Write it again), leave-out (Leave it out)] answered by @person-a: Leave it out`, and an answer as `Leave it out [answer: leave-out]`.

### A task that needs an agent who isn't in the chat

`PUT /api/service/tasks/:id/stopped` takes `missing` beside `summary`, `reason` and `retry` when `GET /api/service/features` says `missingAgents: true`: `{ agent, job }`, the needed agent's key (or handle), and what to call it when the server has no such agent, such as `"the reviewer"`. The summary then says `{agent}` where the name goes: `"{agent} isn't in this chat, so I can't ask for the review."` A summary with `{agent}` and no `missing`, or the reverse, is a 400.

The task's `stopped` gives the summary with the agent's name as it is now. While the agent isn't in the chat, `retry` is `false`, and `missing` is `{ id, key, handle, name, group, people }`: `id` is `""` when the server has no such agent, `group` is `true` in a group chat that isn't archived, and `people` are the people in it, each of whom may add the agent. Once the agent is in the chat, however it was added, `missing` is gone and `retry` is back; a `task` event says so.

`POST /api/tasks/:id/add-agent`, for a person in the task's chat, adds the agent as `POST /api/chats/:id/members` does, then goes on as `POST /api/tasks/:id/retry` does: 200 `{ task, message }`. Both ask the task's agent, as that person's request, with an empty `messageId`: the chat shows only a small line of kind `system`, `<person> added <agent>.` or `<person> asked <agent> to try again.`, never a message in the person's name. A stopped task stands at `needs_you`; the click moves it to `todo`, and its `retrying` carries `added`, the agent's name, when the click added one. 403 for a person who sees the task but isn't in its chat, with who can; 409 when no one can be added to the chat, when the server has no such agent, or when someone clicked already. `POST /api/tasks/:id/retry` is a 409 while the agent isn't in the chat.

### A plan from a service

A service posts a plan as an agent it drives, with steps it already knows: `POST /api/service/chats/:id/plans` `{ agent, title, steps }`. `agent` is the agent's handle, with or without `@`. It does what the agent's own `propose_plan` tool does, as that agent: one task per step, in order, assigned to the agent and created by it, with one plan id, then the agent's `plan` message (the plan card). The `task` and `message` events go out as for a proposed plan, and the plan card follows its tasks the same way. It starts no turn and wakes no one.

- `title`: 1 to 200 characters after trimming. `steps`: a list of 1 to 20 step titles, each 1 to 200 characters after trimming. Anything else is 400 with the reason; nothing is cut short.
- 201 with `{ plan: { id, messageId }, tasks }`, the tasks in step order, as `GET /api/service/chats/:id/tasks` gives them.
- 404 for a chat none of the service's agents is in, 403 for an agent it doesn't drive, 409 for an agent it drives that isn't in the chat.

**A goal's versions**, while `CIRCLECHAT_GROUP_VERSIONS=on` (otherwise every route here is 404, and `groupVersions` is missing from the features):

- `PUT /api/service/plan-groups/versions` `{ key, chatId, agent, open: { number, state? } | null, saved: [{ number, name?, by?, at, approved?, url? }], workRoles?, notSaved?: { number, why } }` replaces what the service sent before. `open` is the version with changes nobody saved; `state`, up to 64 characters, is the service's own mark for what it holds. At most 50 saved versions, a name of 60 characters and a `why` of 200. `by` is a person's id; left out, who saved it and its name stay as they were, or are those of the press. `workRoles`: only a person with one of them may press; left out, everyone in the chat may.
- `POST /api/plan-groups/:id/save-version` `{ number, state?, name? }`, for a person in the chat. The first press counts until the service answers with that number in `saved` or `notSaved`; a later one is 409, and so is one whose `state` isn't the open version's. The service gets `{ type: "version_save", id, key, chatId, number, state?, name?, by, at }` on its socket; `id` is the press's own.
- `GET /api/service/plan-groups/versions?key=`: the state, with a press the service missed as `asked`. `GET /api/chats/:id/group-versions`: `{ groups }`, for whoever sees the chat.

### Agent voice

A service speaks in a chat as an agent it drives, in the first person, while `CIRCLECHAT_AGENT_VOICE` is on (the default). Each route has the plan route's scope checks: 404 for a chat none of the service's agents is in, 403 for an agent it doesn't drive, 409 for an agent it drives that isn't in the chat. None of them but the hand-off wakes anyone, starts a turn or delivers anything. With the setting `off`, every route here but the first answers 404 `{ error: "agent voice is off" }`, and so does a quiet note.

- `GET /api/service/features`: `{ agentVoice, quietLines }`, each true or false. Always there. `quietLines` is true exactly when `agentVoice` is: the quiet note and the hand-off below are there. `trainingChoice` is true while `CIRCLECHAT_TRAINING_CHOICE=on`: a question may then ask whether its answer trains the agent (see [Questions on a task](#questions-on-a-task)).
- `POST /api/service/chats/:id/agent-messages` `{ agent, text }`: 201 `{ messageId }`. An ordinary `text` message by the agent, shown as markdown. `text` is 1 to 20000 characters after trimming.
- **Buttons under an agent's message**: `buttons: [{ value, label }]`, one or two, beside `text` on the route above, or on `PATCH /api/service/status/:messageId` when the status message ends as the answer. `value` is 1 to 64 of `A-Z a-z 0-9 _ . -`, `label` 1 to 40 characters. Not together with `question`. `workRoles` beside them, with the names and checks a question's have, limits who may press; left out, anyone in the chat may, and an empty list is 400. It is no question: no task, nothing on the Board, nothing under Needs input. `GET /api/service/features` says `messageButtons: true` while agent voice is on; an older server ignores the field and shows the message alone.
  - `POST /api/messages/:messageId/press` `{ value }`, for a person in the message's chat: 200 with the state. The first press counts, for both buttons; a later one is 409. Someone without the role gets 403, and the button stays for the others. In the web app the buttons go, and the press is the person's own message, "Save it" (see [Answers in the chat](#answers-in-the-chat)).
  - The service that drives the agent gets `{ type: "button_pressed", ...state }` on its socket, and reads the state with `GET /api/service/messages/:messageId/buttons`, for a press it missed: `{ messageId, chatId, buttons, workRoles?, pressed: { value, label, by: { type, id, handle, name, workRoles }, at } | null }`. The server records the press and does nothing else.
  - `PATCH /api/service/messages/:messageId/buttons` `{ buttons: [] }` takes them away. The message stays, and once pressed, so does the line.
- `POST /api/service/chats/:id/status` `{ agent, line, helpers?, planId? }`: 201 `{ messageId }`. A message by the agent of kind `status`, with `body` = its line and `meta` `{ line, helpers, planId?, done: false }`. `line` is 1 to 200 characters. `helpers` is 0 to 60 of `{ id, name, line, state, taskId?, url?, number?, paused? }`: `id` is 1 to 64 of `A-Z a-z 0-9 _ . -`, unique in the message; `name` 1 to 60 characters; `line` 0 to 120; `state` one of `running`, `waiting`, `done`, `failed`, `stopped`; `taskId` a task in that chat; `url` an `https:` address of at most 2000 characters, what the helper produced (400 `"helper 1's url is an https address"` otherwise; `null` or absent is none); `number` the number of a page under a step, such as `1.3`, shown in a column of its own; `paused: true` beside `stopped` when it can go on. A step's `line` that is only a count, such as `0 of 7`, stands behind its name. Other fields on a helper are dropped. `planId` is a plan with tasks in that chat; the web app then hides that plan's card in the chat (the board keeps its tasks). Runs of whitespace become one space and ends are trimmed; anything else is 400 with the reason, and nothing is cut.
- `PATCH /api/service/status/:messageId` `{ line?, helpers?, done? }`: 200 with the status body. Only the service that posted it, in a chat it still sees; 404 otherwise. `helpers` replaces the list; each helper's `request` stays with its `id` across replacements, even if it leaves the list and comes back. `message_updated` goes out when something changed.
- `GET /api/service/status/:messageId`: 200 with the status body, `{ messageId, line, done, helpers: [{ id, name, line, state, taskId?, url?, request? }] }`. `request` is `stop` or `background` once a person asked for it. A press on the one stop is in it as `stop` until the service has read it here, also where the work stands already.
- `POST /api/status/:messageId/helpers/:helperId` `{ action: "stop" | "background" }`, for a person: 200 with the status body. Only a member of the message's chat: 404 for a chat the person can't see, 403 for one they see without being in it (an admin, say), 403 for a service's token. It records the helper's request; stop wins over background, and a `done`, `failed` or `stopped` helper takes none (409). Stop on a helper with a `taskId` first cancels that task with the person's own `PATCH /api/tasks/:id` `{ status: "cancelled" }`, so the task rules apply and the task's `statusBy` names the person. `message_updated` goes out. What a stop or a background means for the helper is the service's to do: it reads `request` in the PATCH answer or with GET.
- `POST /api/service/chats/:id/handoffs` `{ agent, text }`: 201 `{ messageId, to }`. A quiet hand-off from the agent to the other agents in the chat that `text` @mentions. It is stored and routed exactly as the agent's own message: a `text` message by the agent with `meta` `{ quiet: true, service }`, under a new goal, which each agent it mentions gets as a hand-off (hop 1), through its service as a request from the agent when a service drives it. `to` lists the handles it went to. `text` is 1 to 2000 characters after trimming (400 otherwise). A `text` with no @mention is 400 `"a hand-off names an agent with @"`; one that mentions no other agent in the chat is 409, such as `"the hand-off reaches no agent: @reviewer isn't in that chat"`. Nothing is stored on a refusal.

**The clock of an agent's work** (`features.workClock: true`). The server keeps how long an agent has worked, and the browser counts the seconds.

- A task of an agent has `work: { worked, since, silent? }`: `worked` in ms without the running stretch, `since` when it began to run, or null. It runs while the task is `working`, stands in every other status, and has its total once the task is `done` or `cancelled`. The same status or a new `progress` never starts it anew. `GET /api/state` has the server's time, `now`.
- A status message has the same in `meta.clock`, and each helper in `clock`: its task's, or, without a `taskId`, its own while its state is `running`. The message's runs while one of its helpers' does, or, without helpers, until it's done. `waiting: true` on the POST or PATCH of a status message stops it while the agent waits for a person, `false` starts it again. An answer that moves the task on ends `waiting` by itself, and the web app then says "Going on after the answer." until the next `line`.
- **Signs of life**: `POST /api/service/alive` `{ tasks: [ids], statuses: [ids] }` every 20 seconds, with everything the service works on, also when both lists are empty: 200 `{ ok: true }`. Other agents' ids are ignored. A clock whose task and message had no sign for 60 seconds stops at the last one, with `silent` set to it. How long a step takes never matters. A service that never sent a sign counts as there while its socket is open. A restart of the server begins the 60 seconds anew.
- **Its place**: work that goes on is last in the chat, in the order it began, then a question that waits. Work that's done stands where the chat ended then: its `ts` becomes that time, and `meta.startedAt` keeps when it began. Work that was silent for 10 minutes keeps its place like that too (`meta.parked`); when its agent comes back, a copy stays there and the message goes on at the end under its own id. `GET /api/chats/:id/messages` gives, beside a page of messages, `work`: the open status messages from before that page.
- **One stop** (`features.wholeStop: true`): `POST /api/status/:messageId/stop`, for a person in the chat. For a status message posted with `wholeStop: true` it records `stop: { by, byId, at }` in the status body and sends the service `{ type: "status_stop", messageId, chatId, by, byId, at }`; what to end is the service's to do. For any other, whose agent has no stop for its whole work, the server posts the person's own message to the agent, `stop`, which ends its work, to that agent alone, whose request has its @handle before it; with several works of that agent open in the chat it names the goal, else the running step (`Please stop "<name>" for now.`), and `end` is 409, for `stop` alone ends them all. From the press on it says "Stopping…" and shows no clock; once the work stands (`waiting`, or a step `stopped`) or is done, "Stopped" (`meta.stopped`), unless every step was done. It stays until then: a service that is there and no longer names the work (`POST /api/service/alive`) has ended it, and one that is gone shows as no sign of life. For an agent told in the longer words, its next word, or 3 minutes, brings the button back. When stopped work goes on, `stop` is gone from it. When the agent then asks a question on a task that isn't one of the work's own, the work's clocks stand until that question is answered or closed. `cli.ts agent-stop <agent> --off` hides Stop on the work of an agent that has no way to stop (`--on` takes it back, alone it lists them). 409 once the message is done. The web app shows Stop while the clock runs, also on a message without helpers, and beside the agent's dots, where it writes `@agent stop`. While it stands, the message's menu has "End this work", which asks once and sends `{ end: true }`; `stop` then carries `end: true`, so a service that posts `wholeStop: true` takes a `status_stop` while it waits too.

- **The same work again** (`features.workAgain: true`): `again: true` on `PATCH /api/service/status/:messageId` opens a message that is done, with the line and helpers beside it. It goes on last in the chat, with its steps and the time it had; an earlier stop is over. With `done: true` beside it (`features.endsAgain: true`) it's done again at once, such as "Design ended" in the message that said "Design stopped": one event, and no page shows it at work in between. Not together with `text`, and 409 for one that ended as an answer. On an open message it changes nothing.
- **Lines under a step** (`features.workLines: true`): `under: "<helper id>"` on a helper shows it as a line under that one, such as each page under "Design pages". One level, among the message's 20 helpers. The plan card of a helper's `taskId` isn't drawn in the chat, whichever plan that is.
- **The steps of a line** (`features.rowSteps: true`): `steps: [{ id, name, state, ms?, try? }]` on a helper, at most 20, names of 1 to 60 characters: what its agent does for it, the whole list from the start. `state` is `waiting`, `running`, `done`, `skipped` ("Not needed") or `stopped`; `ms` is the time its agent kept for a finished one. One that runs again is an entry of its own with the same id and `try: 2`. The server counts a running step's time while the helper's own clock runs, so not while it waits. Send the list each time: left out, the helper has none. A helper with such lines under it has the sum of their times.
- **The goal's name** (`features.goalTitles: true`): `about: "<task id>"` on `POST /api/service/chats/:id/agent-messages` says which work a message is about. While two or more goals are open in the chat, the web app says the goal's name above each message that has one: by `about`, its question's task, or its status message's plan. With one goal open, nothing is said, so a text needn't name it.

### Several questions on one card

`features.questionGroups: true`. On `POST /api/service/tasks/:id/comments`, beside `choices` with one entry, the button that sends everything, such as `{ value: "start", label: "Start" }`:

- `groups`: 1 to 5 of `{ id, label, choices, many?, own?, need? }`, with 0 to 12 choices `{ value, label, description?, recommended?, file?, note? }` each. `many: true` takes any number of them (checkboxes), else exactly one (round buttons). What's `recommended` is ticked at first, at most one without `many`. `file` asks for files, `note` for a line of text. `own: true` takes the person's own words, in place of a choice where one is taken; a group without choices needs it, and it can't stand beside a `note`.
- `need` (`features.neededGroups: true`), 1 to 80 characters, such as `"Choose a theme"`: the group needs an answer, also with `many`, and that is what the card, and a 400, say without one.
- **A number** (`features.groupNumbers: true`): a group with `number: { min, max, start, after? }` and no `choices`, `many` or `own` asks for a whole number, within 0 to 1,000,000. `start` stands in its field, and `after`, up to 120 characters such as `"minutes"`, is small behind it. Nothing but digits up to `max` can be typed or pasted. Without `need`, an empty field says "Enter a number from 0 to 60". Its answer is `{ values: [], number }`.
- The button can always be pressed. Before every group has what it needs, the card says at each what's missing and goes to the first.
- `POST /api/tasks/:id/comments/:cid/answer` `{ choice, groups: { <group id>: { values, text?, files? } } }`. The question's `answer` then has `groups`, with every group in it and the values in the order they were sent (`[]` is an answer), and `said`, all of it in one line, which is also the person's message in the chat.
- No `pick`, no menus and no `ownAnswer` beside them.
- **In a window** (`features.groupsWindow: true`): `groupsButton: "Edit layout"` puts the groups behind a button of that name, and the question keeps its own 1 to 6 choices. `recommended` is then what's in use now. "Apply changes" answers with the choice `groups`, and `said` names only what changed; with nothing changed it's 400. "Cancel" changes nothing.
- **A picture that follows each click** (`features.groupsPreview: true`): `groupsPreview: true` beside `groupsButton`, for a question in a window. As the window opens, and after each click, the service gets `{ type: "groups_preview", previewId, chatId, taskId, commentId, groups }` on its socket, `groups` as in an answer, and sends the picture as the body of `POST /api/service/previews/:previewId`, a PNG or JPEG of at most 2 MB, within 5 seconds: 200, or 404 once nobody waits, such as after the person's next click. Nothing is stored, and it's no answer. The person's message after "Apply changes" has each change on its own line.

### Numbers a person may change while the agent works

`features.taskNumbers: true`. Such as how many minutes an agent waits for an answer. They belong to the task's plan group in its chat, so every task of the group has the same; a task in no group has its own. A task's window shows them, each with its field.

- `PUT /api/service/tasks/:id/numbers/:key` `{ label, min, max, after?, value, by?, workRoles? }`, for a task of an agent the service drives: 200 with `{ number }`. Sent again, it changes the words and the limits, and the value only while no person chose one. `by` is the id of the person in the chat who chose the value, such as in the answer to a card: it then counts as theirs. `workRoles`, sent each time, are the roles that may change it, by a question's rule; without them it's whoever may answer questions. 403 for a `by` who may not. 400 for limits a person's value doesn't fit, and for more than 8 numbers; 403 for a number another service made.
- `GET /api/service/tasks/:id/numbers`, for a service with an agent in the chat: `{ numbers: [{ key, label, min, max, after?, value, by? }] }`. A change wakes nobody, so the agent reads it each time it needs it.
- `GET /api/tasks/:id/numbers` and `PUT /api/tasks/:id/numbers/:key` `{ value }`, for everybody who sees the task; 403 for changing it without one of its roles, and the web app then shows the number without a field. A change sends `plan_group`, or `task` for a task in no group.

### Several pictures on one card

`features.questionGallery: true`: `pictures: [{ file, label }]`, 1 to 12 PNG or JPEG files on the task, not together with `picture`. Each shows with its name and opens big. On a question with `approve` and one choice that takes a note, each has "Ask for a change", which begins the card's text field with the picture's name.

### A question that shows as a message

`features.messageCards: true`. On `POST /api/service/tasks/:id/comments`: `asMessage: true`, only together with `optional: true`. The web app shows the whole text in the agent's bubble, with its `link` and its `picture` or `pictures`, and its 1 to 3 choices as small buttons under it. One with `note: true`, such as "Change", opens a field for the person's words; any other answers at once. It waits for nobody. Not together with `groups`, `pick`, `takes`, `stays`, `series`, `ownAnswer`, `training` or an approval (400). After an answer or a closing only the buttons go. A message whose text is the question's own shows it once.

### What a task made

`features.taskResults: true`. `PUT /api/service/tasks/:id/results` `{ results: [{ name, url?, file?, newest?, newestFile?, picture? }] }`, for a task of an agent the service drives, while it's worked on and after: 200 `{ task }`. The whole list each time, 0 to 40; the same list again changes nothing.

- Addresses only from this server's list, `CIRCLECHAT_RESULT_ADDRESSES`: any other is 400 and named in `error`, and so is every address while there's no list (`features.resultLinks: false`). A step's `url` in a status message that isn't on the list is left out, and the message stays.
- `name` is one line of 1 to 60 characters. One of `url`, an `https:` address of the exact version, and `file`, the id of a file on the task, or neither when there's only a `picture` (`features.pictureResults: true`). `newest` is an `https:` address of a newer version; `newestFile`, not together with it, is the same as the id of a file on the task (`features.resultNewestFile: true`), and only that link goes when the file does. `picture` is a PNG or JPEG on the task.
- The task has `results` in every route and event, and no such field without any. A picture that is gone is left out, and a result whose file is gone too.
- The web app shows them at the top of the task's window. In the agent's status message a finished step has a small "Open" for the one thing its task made ("Open the wireframe" for a result named "Wireframe", in any version, that is only a picture), or the names of several; without results it opens the row's `url`. Of a thing in several versions, it's always the newest: the one without `newest` or `newestFile`. A finished page, a row with `under`, opens its `url`, else its task's `url`, else its `picture`, large, and never a `file`. The list may be sent again later, such as with the page's address in place of its picture.

### A card that stays while a change is made

`features.questionStays: true`. On `POST /api/service/tasks/:id/comments`, beside `choices`:

- `stays: true`: after a press that asks for something else, any but `approve`, a choice with `ends` or one with the person's own words, the card stays in the chat while the task is `working`: out of use, last, with the clock and the Stop of its agent's work, which isn't shown beside it.
- `replaces: <question id>`: this question takes the place of an earlier one of the same agent on the task, in the message that carried it, so no new message is needed. When a person said what they want in words of their own, with the answer or in the chat, the earlier one stays where it is, without its buttons, and the server gives this one a message of its own, last in the chat. Sent twice, the second answer is 200 with the question that's there. An old one nobody had answered is closed. 409 for any other question.
- `features.approvalReplaces: true`: what `replaces` may do to an approval (a choice whose `value` is `approve`). An agent can't end one: `/close` stays 403 for it. It can only ask it anew.
  - The old question then carries `closed: { at, by: "<the new question>" }`, and its `answer` stays `null`: neither a yes nor a no. The web app says "A newer version took its place", with a link to the task's question.
  - 409 with `answered: true`: a person approved the old one. Their yes stands, and nothing is posted. An answer that asks for a change lets the new question come.
  - 409 without `answered`, and the old one stays open: the new question has no choice `approve`, is `optional`, or its `approve` is for more work roles than the old one's.
  - A later answer to the old question is 409. So is a `/close` that takes a choice on it, with `replaced: true`; a bare one is 200.
- `notice`: one line of at most 200 characters above the buttons, such as why a change came to nothing.
- `features.questionUnchanged: true`: `unchanged: true` beside `replaces`: nothing came of what the person wrote. The same card opens again, also after words of their own, and no second one comes.
- A next question without `replaces`, or the end of the task, lets the old card go.

### The pages a question is about

`features.pageList: true`. A question may take `pages: [{ id, name, level, dialog?, mark?, note?, can? }]`, 1 to 60 in the order to show. `level` is 1 to 3: a page stands below the one it opens from, so the first is 1 and none is more than one deeper than the one before it. The web app numbers them 1, 1.1 and 1.1.1 and counts them, both without dialogs and removed ones. `mark` is `new` or `removed`; a removed page is crossed out. `note` is up to 80 characters beside the name.

`features.pageListEdit: true`. With `pagesEdit: true`, on a question without `asMessage`, a person who may answer changes the list on the card. `can` says which of `remove`, `dialog` and `page` a page offers; a removed page can be put back. Each press sends the service `{ type: "pages_change", changeId, chatId, taskId, commentId, by, change }`, `change` one of `{ do: "remove" | "back" | "dialog" | "page", page, sure? }` and `{ do: "add", name, from?, sure? }`. The service answers `POST /api/service/page-changes/:changeId` within 5 seconds with the whole new list, `{ pages, picture? }`, where `picture` is `{ file, alt }`, a PNG or JPEG on the task that takes the place of the card's own when what it shows changed too, with `{ refused }`, one sentence, or with `{ confirm, button }`: a sentence and the button that sends the same change again with `sure: true`. An answer up to a minute late still counts, unless a newer change came. It's no answer to the question, which stays open.

### What the agent decided by itself

`features.questionDecided: true`. A question may take `decided: [{ id, group, label, value, question?, ask? }]`, 1 to 40 in the order to show. The web app lists them on the card, those of one `group`, such as a page, under its name; more than 8 are folded. Not together with `asMessage`, `groups` or `pick`.

- `question: { taskId, id }` is the question the agent took by itself. "Change" asks it again and goes to it, and its answer comes on that question. One that can't be asked again (gone, taken for good, answered by a person, in another chat) is left out of the line when the card is read. Only people who may answer it have the button, and the server checks it.
- `ask: true`: "Change" goes to the chat's message field (in a task's window, it opens a field), and the person's words answer the card: `POST /api/tasks/:id/comments/:cid/answer` `{ choice: "change", text, decided: "<id>" }`. The question's `answer` then has `decided`, `text` and `said`, the line's label with the words. The card needs a choice `change` with `note: true`. No comment of its own follows.
- A line with neither has no button.

### Words written in the chat's message field

In a chat, a card has no text field of its own. "Change", a choice with `note: true` and an answer in own words go to the message field at the bottom, with a small line above it, such as "Changing: the brief", and an x. Lists, number fields and short fields of a form stay on the card.

- `features.questionAbout: true`. A question may take `about`, the thing in 1 to 60 characters, such as "the brief". Without it the line has the question's title.
- What the person sends is the question's answer, as from a field on the card. Their message has `meta.answers` `{ taskId, commentId, asked }`, with the line in `asked`. No request is made for it.
- Typing stops the question's countdown, as a click does.
- A question that is answered or closed meanwhile takes no answer. The words stay in the field, and the field says so. Sent again, they are an ordinary message: `POST /api/chats/:id/messages` `{ body, about: { taskId, commentId, decided? } }`. The message has `meta.about` `{ taskId, commentId, line }`, and the agent's request has the same `about`.

### A step's own window

A click on a step's name in a status message opens a window with that name, and the rows `under` it as a list, each with its sign and its time. A row without `taskId` has its own clock, which runs while its `state` is `running`.

- `features.rowResults: true`. A row without `taskId` may take `resultsOf`, the id of a task in the chat whose results belong to it.

### Answers in the chat

An answer with a button, a list, a field or a file, on a question a message in the chat carries, and a press on a message's button, is also a message in the chat by the person who gave it: the label, with the list's or the field's value, the file's name or the note. Its `meta.answers` is `{ taskId, commentId }` or `{ messageId }`. It wakes no agent and starts nothing. No service gets it, neither in its messages nor as an event: the `task_comment` and `button_pressed` events carry the answer.

### An agent that brings another one in

`POST /api/service/chats/:id/bring` `{ agent, bring, taskId, text }` adds the agent `bring` (its key or mention) to the chat, with `text` as the agent's own message and "Undo" under it: 201 `{ messageId }`, or 200 `{ already: true }` when it's there.

- Off until root allows it on the server: `cli.ts agent-brings <agent> <other>`, one other agent for each. `agent-brings` alone lists them, `agent-brings <agent> --off` takes it back. `GET /api/service/features` has `bringAgents`, the keys the service's agents may bring. Everything else is 403 `not_allowed`; there is no route to add any other agent.
- Only for an open task of that agent in that chat, in a plan group that a person's request to it started. Otherwise 409 with a `reason`: `no_place` (a direct or an archived chat), `no_task`, `no_request`.
- `POST /api/messages/:messageId/undo-bring`, for a person in the chat, takes it out again and cancels its open tasks there. After that, or after a person removed that agent from the chat, it's 409 `removed` for good; a person may add it again.

**Quiet lines.** Some lines are for other services, not for people: a hand-off above, and a service's note posted with `quiet: true` on `POST /api/service/chats/:id/messages` `{ note, quiet: true }`. A quiet note is a note alone: with `agent` or `text` it is 400 `"a quiet note is for other services: it carries no instruction to an agent"`, without a note 400, a `quiet` that isn't true or false 400, and with the setting `off` 404 `{ error: "agent voice is off" }`. It is stored like any note (kind `service`, `meta` `{ service, agent: "" }`) with `meta.quiet: true`, and the answer is as before. Quiet lines stay in the chat's messages, for people's routes and services' alike, and go out as `message` events. The web app hides them and sends no notification for them. The chat list (`GET /api/chats`) leaves them out of a chat's `last`, its `unread` count and its place in the list, whatever the setting.

The web app shows a status message as the agent's: the line, one Stop, then a row per helper, with its state (`waiting` reads "next"), its line and its clock. The web app offers Stop only; the route above still records `background` from callers that send it, and a backgrounded helper shows as an ordinary row. A helper with a `url` has its name linked to it, and any `https://` or `http://` address in a helper's line is a link; both open in a new tab. A quiet line is hidden. A service's note with an agent (`meta.agent`) shows as that agent, and the server's note about a request nobody has picked up (`meta.reason: "service_waiting"`, which names its agent in `meta.agent`) reads "I haven't picked this up yet. My service isn't answering." With the setting off, all of them show as before, and a status message shows as a note with its line.

### Images on a task

A service attaches a file to a task for the agent it drives: `POST /api/service/tasks/:id/files` with `{ name, data }` for an image, or `{ name, text, markdown? }` for a text file, as `POST /api/service/agents/:handle/files` makes one. The file is the agent's the task belongs to, by the same rule as a service's comment: the driven agent it's assigned to, or else the driven agent that created it. It sits on the task alone, with no message, and is listed, downloaded and deleted (`DELETE /api/service/files/:id`) like the agent's other files on a task.

- `data` is the image's bytes in base64. Only `.png` and `.jpg`, at most 5 MB decoded. The bytes decide, never the name or a Content-Type: a `.png` must start with the PNG signature and its `IHDR` chunk, a `.jpg` with the JPEG start-of-image marker. SVG, HTML and every other type a browser runs are refused.
- 200 with `{ files }`, as `GET /api/service/files` gives them.
- 400 with the reason for a refused file: a name that isn't `.png` or `.jpg`, bytes that don't match the name, over 5 MB, data that isn't base64, both or neither of `data` and `text`. 404 for a task in no chat of the service's, or archived; 403 for a task that is no driven agent's; 409 for an agent no longer in the task's chat.

People see such a picture with `GET /api/files/:id/image`, with the download's access rule: anyone who can see the file's chat, else 404. It serves only a file named `.png` or `.jpg` whose bytes are a PNG or a JPEG, inline: `content-type` `image/png` or `image/jpeg` from its bytes, `content-disposition: inline`, `x-content-type-options: nosniff`, `content-security-policy: default-src 'none'; sandbox`, `cross-origin-resource-policy: same-origin` and `cache-control: private, max-age=300`. Anything else is 404 there. `GET /api/files/:id` is unchanged: every file, a picture included, downloads as an attachment, `application/octet-stream`. The web app shows each PNG or JPEG on a message or a task as a picture above its download link, and opens it full size on a click.

### A PDF's pages

A service gets one page of a PDF in its chats as a PNG: `GET /api/service/files/:id/pages/:n?dpi=100`, with the same access rule as `GET /api/service/files/:id`. The page is drawn by poppler's `pdftoppm` in the PDF reader's container (no network), then kept with the file, so it is drawn once.

- `n` is 1 to 300, and never past the PDF's last page when its page count is known; `dpi` is 50 to 200, 100 by default.
- 200 is the PNG: `content-type: image/png`, `content-disposition: inline; filename="<name>-page-<n>.png"`, `x-content-type-options: nosniff`, and `x-page-count` with the PDF's page count when it is known (from its text reader, even for a scan).
- 400 `{ error }` for a page or dpi out of range, or a file that isn't a PDF; 404 for no such file in the service's chats, or a page past the last (`"the PDF has 3 pages"`); 422 with the reason the page couldn't be drawn (damaged or encrypted, too slow, over 5 MB or 4,096 pixels a side at that dpi: ask for a lower one, or the reader isn't available).

A person's picture on a message (`.png`, `.jpg`) is listed in the request's `files` with no `text`, as an agent's file is. Its bytes are at `GET /api/service/files/:id`, and its text route says `{ state: "none", reason: "it's a picture: look at it with view_file" }`.

### The gateway route

A separate listener, only with `CIRCLECHAT_GATEWAY_PORT` set (see [Configuration](configuration.md)), for one program: a model gateway in front of the agents. Every request needs `Authorization: Bearer <key>` with the key in `CIRCLECHAT_GATEWAY_KEY_FILE`; anything else gets 401 with no detail. The main port answers 404 for all of these.

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/gateway/tasks/:id` | | `{ task, status, settings, open }`. `open` is false for a done, cancelled or archived task, or one in an archived chat. 404 for no such task. |
| GET | `/gateway/agents/:handle/tasks` | | `:handle` is the agent's handle or its key. `{ tasks: [ids] }`: the open tasks assigned to the agent in the chat of the turn it has running now. Empty when the agent is idle or unknown. |
| GET | `/gateway/agents/:handle/tasks/:id` | | `{ on }`: true when the agent created the task or is assigned to it. |
| POST | `/gateway/tasks/:id/cloud-switch` | `{ n, reason }` | The only write. `n`: a whole number from 1, the gateway's count of moves for the task; `reason`: `stalled` or `cloud_from_start`; no other fields. 201 when recorded: a system line in the task's chat, with the server's text, and the `task` event. 200 `{ duplicate: true }` when that `n` is already recorded, and nothing changes. 400 for a bad body, 404 for no such task, 409 for a done, cancelled or archived task. |

### Model metrics

How each model performed, for the **Metrics** page. Every signed-in person may read it. The server asks the model gateway named by `CIRCLECHAT_METRICS_URL` (see [Configuration](configuration.md)) for `GET /metrics/v1/summary?range=&bucket=[&agent=]` with `Authorization: Bearer <key>`, and passes on only the fields below. The key never reaches the browser.

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/metrics/models?range=24h\|7d\|30d&bucket=hour\|day&agent=<name>` | | `range` defaults to `24h`; `bucket` to `hour` for `24h` and `day` otherwise; `agent` is optional, 1 to 64 of letters, digits, `.`, `-` and `_`. `{ configured: false }` when the settings are unset or the gateway has no metrics key. Otherwise `{ configured: true, range, bucket, generatedAt, agents, rows, totals }`: `rows` per bucket `start`, `route` and `model`; `totals` per `route` and `model` over the range; each with `calls`, `failed`, `tokensIn`, `tokensOut`, `tpsMedian` and `tpsP10` (output tokens per second, the median and the slowest 10%), `ttftMedianMs` and `ttftP90Ms` (time to first token). Any number may be `null`. 400 for another range, bucket or agent, without asking the gateway. 502 with a plain sentence when the gateway fails, refuses the key or doesn't answer within 8 seconds. |

## Integrations

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/apps/catalog` | Any | | The app catalog: ids, names, categories, auth mode (`token` or `oauth`), provider setup status, OAuth actions, fields and token help. `connect` on each app (and in `github`) is the best way to connect it here: `way` is `builtin_oauth`, `catalog`, `token` or `needs_admin`. |
| GET | `/api/connections` | Any | | All connections with grants, policies, account email and scope summary (never tokens). |
| POST | `/api/connections` | Any for `identity: "user"`, Builder for `"agent"` | see below | Creates a token/GitHub/HTTP connection. A personal connection is granted everywhere at once and still only works on its owner's requests. |
| POST | `/api/connections/oauth/start` | Builder | `{ app, identity?, reconnectId?, card? }` | Starts one-tap OAuth connection for a Google or Microsoft catalog app (`access_type=offline` and `prompt=consent` for Google; `offline_access` for Microsoft). Returns `{ url }`, or 400 with `needsSetup: true` if the provider is not configured. `card: { id, scope: "chat" \| "agent" }` finishes a connect card and returns to its chat. |
| PATCH | `/api/connections/:id` | Builder, or the owner of a personal connection | `{ name?, repos?, baseUrl?, secret?, enabled? }` | `enabled: false` turns it off. OAuth connections can't be renamed. |
| PUT | `/api/connections/:id/grants` | Builder | `{ grants: [{ type: "workspace" \| "chat" \| "agent", id? }] }` | Replaces all grants. `[]` is off everywhere. |
| PUT | `/api/connections/:id/policies` | Builder | `{ policies: { "<tool>": "allow" \| "ask" \| "block" } }` | A key `"<tool>@chat:<chat id>"` sets the rule for one chat. |
| POST | `/api/connections/:id/test` | Builder, or the owner of a personal connection | | `{ ok, detail }`. Runs the app's token check (refreshing OAuth tokens first if needed, or checking Composio connected account status and marking `needs_reconnect` when expired). |
| PUT | `/api/connections/:id/tools` | Builder | `{ enabled: string[] }` | Updates which tools are switched on for a Composio catalog connection. |
| POST | `/api/connections/:id/refresh-tools` | Builder | | Re-fetches the tool list for a Composio catalog connection. New tools arrive switched off. |
| DELETE | `/api/connections/:id` | Builder | | Revokes OAuth tokens or Composio connected accounts at the provider (best effort) and deletes the key, grants and policies locally. |
| GET | `/api/catalog/status` | Any | | Role-scoped Composio catalog status (never returns keys or tokens). Members get `{ configured, appCount }` (in managed mode, also `{ managed, pricePerCallEur, unavailable, unavailableReason, outOfCredits }`); builders add sync fields (`lastSyncAt`, `lastSyncError`, `syncing`, `enabledToolCap`); admins add `{ source, projectName, callsToday, callsMonth }` (where `source` is `"managed" \| "settings" \| "env" \| "none"`, plus `costTodayEur` and `costMonthEur` in managed mode). |
| PUT | `/api/catalog/key` | Admin | `{ apiKey }` | Validates the Composio API key, stores it encrypted in the vault, and refreshes the catalog. Returns 400 in managed mode. |
| POST | `/api/catalog/key/test` | Admin | `{ apiKey? }` | Tests a Composio API key (or the saved/env key when omitted) without saving it. In managed mode, checks the managed gateway `/_meta` endpoint instead. |
| DELETE | `/api/catalog/key` | Admin | | Removes the saved Composio API key from the vault (falls back to `CIRCLECHAT_COMPOSIO_KEY` if set). Returns 400 in managed mode. |
| POST | `/api/catalog/refresh` | Builder | | Refreshes `/_meta` (in managed mode) and the cached Composio app catalog now. |
| GET | `/api/catalog` | Any | `?q=&category=&page=&pageSize=` | Searches the cached Composio app catalog (default 24 apps per page, capped at 48, excluding deprecated apps, built-in duplicates and the internal meta-toolkit). Returns `{ configured, managed, unavailable, unavailableReason, syncing, apps, page, pageCount, categories }`. |
| GET | `/api/catalog/apps/:slug` | Any | | Returns details, auth mode, required/optional fields and existing connections for one Composio catalog app. |
| GET | `/api/catalog/logo/:slug` | Any | | Proxies and caches the app's logo image from the allowlisted logo host (200 KB cap, image validation) with a neutral letter-tile SVG fallback. |
| POST | `/api/catalog/connect` | Builder | `{ slug, mode?, identity?, accountLabel?, fields?, reconnectId?, card? }` | Connects a Composio catalog app: returns `{ url, state }` for OAuth Connect Link, or `{ connection }` for no-auth and API-key/Basic/Bearer apps. |
| GET | `/api/setup-cards/:id/step` | Builder in the chat | | How the app on a connect card can be connected now: `{ step: { way, slug?, tokenToo?, text?, setupProvider?, app, reconnectId } }`. |
| POST | `/api/setup-cards/:id/allow` | Builder in the chat | `{ connectionId?, scope: "chat" \| "agent", fresh? }` | Lets the card's agent use a connection, in this chat or everywhere it works, and wakes it. |
| POST | `/api/setup-cards/:id/accept` | Builder in the chat | `{ name?, job?, instructions? }` | Creates or changes the agent on the card, with your edits. Returns `{ ok, agent, chatId? }`. |
| POST | `/api/setup-cards/:id/decline` | Builder in the chat | | Not now. |
| GET | `/api/mcp` | Any | | MCP servers with tools, grants and policies. |
| POST | `/api/mcp` | Builder | `{ name, transport: "http" \| "stdio", url?, command?, args?, secrets? }` | Connects and lists tools, all off. Returns `{ server, refresh }`. |
| POST | `/api/mcp/:id/refresh` | Builder | | Lists tools again. New tools arrive off. Returns `{ tools, added, server }`. |
| PUT | `/api/mcp/:id/grants` | Builder | as for connections | |
| PUT | `/api/mcp/:id/policies` | Builder | `{ policies: { "<server>__<tool>": "allow" \| "ask" \| "block" \| "off" } }` | |
| DELETE | `/api/mcp/:id` | Builder | | Also deletes its secrets, grants and policies. |
| GET | `/api/logins` | Builder | | Lists saved website logins (`id`, `name`, `host`, `username`, `hasTotp`, `notes`, `agents`, `lastUsedAt`, `lastUsedBy`). Never returns passwords or 2FA secrets. |
| POST | `/api/logins` | Builder | `{ name, host, username, password, totpSecret?, notes?, agents? }` | Saves a website login encrypted in the vault (up to 200). `totpSecret` accepts a Base32 key or `otpauth://totp/...` link. |
| PATCH | `/api/logins/:id` | Builder | `{ name?, host?, username?, password?, totpSecret?, clearTotp?, notes?, agents? }` | Updates a website login. Leaving `password` empty keeps the saved password. |
| DELETE | `/api/logins/:id` | Builder | | Deletes the login and its saved agent approval policies. |

Bodies for `POST /api/connections`:

| Kind | Body |
|---|---|
| Catalog app | `{ preset: "linear", secret, fields?: { ... }, name?, identity? }` |
| GitHub | `{ app: "github", name, secret, repos?: ["owner/name"], apiBase?, identity? }` |
| Any HTTP API | `{ app: "http", name, baseUrl, secret?, authHeader?, authScheme?, identity? }` |

## Triggers

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/triggers` | Any | | Triggers for chats you can see (admins: all), with `/hooks/` path, `hasSecret`, `tz`, `untilTs`, `pausedReason`, `failStreak`, `runAt`, `createdByType`, `createdById`, `requestedBy`, `watch`, `scheduleText`, `nextRunAt` and the last 5 runs. |
| POST | `/api/triggers` | Builder | `{ kind: "webhook" \| "schedule", name, chatId, agentId, prompt, secret?, schedule?, runAt?, watch?, tz?, untilTs?, filter?, enabled? }` | The agent must be in the chat. Provide `schedule` (5-field cron), `runAt` (future epoch ms within 1 year for a one-off), or `watch: { url, every, after?, before?, ignoreNumbers? }` (`every`: `15m`, `30m`, `1h`, `6h` or `24h`, max 20 active watches per workspace); `tz` is an IANA time zone (`""` = server local); `untilTs` is an optional end timestamp in ms (`0` = none). |
| PATCH | `/api/triggers/:id` | Builder | any of the fields | Re-enabling (`enabled: true`) clears `pausedReason` and `failStreak`. Extending `untilTs` on an ended schedule re-enables it. Updating watch `url`, markers or `ignoreNumbers` resets the stored baseline. |
| POST | `/api/triggers/:id/check` | Builder | | Runs one page-watch check immediately (rate limited: 5 per minute per trigger, 20 per user). Returns `{ result: { status, checkedAt, changedAt?, error? }, trigger }`. 404 unless it is a watch in a chat you can see. |
| DELETE | `/api/triggers/:id` | Builder | | |
| GET | `/api/events/apps` | Builder | `?chatId=&agentId=` | Connected apps that can start this agent in this chat. |
| GET | `/api/events/types` | Builder | `?chatId=&agentId=&connectionId=` | Events of one app, each with `type`, `name`, `description` and `settings`. |
| POST | `/api/events` | Builder | `{ name, prompt, chatId, agentId, connectionId, type, settings?, quiet? }` | Makes an app event. It is a trigger with `event` set, so the other trigger routes work with it. `quiet` is `true` unless you send `false`. |
| POST | `/api/app-events/composio` | None | Signed by Composio | Events for a self-hosted server. 404 until the first catalog event is made. |
| GET, PUT | `/api/agents/:id/checkin` | Any, Builder | `{ mode: "off" \| "mornings" \| "often" }` | An agent's own check-ins. |
| GET | `/api/triggers/:id/runs` | Builder | | The last 50 runs, each with `status`, `summary`, `error` and `ts`. |
| POST | `/api/trigger-runs/:id/replay` | Builder | | Fires the trigger again with that run's body. |

## Web search

All admin only.

| Method | Path | Body | Notes |
|---|---|---|---|
| GET | `/api/web-search` | | Search tools in order, with `hasKey` but never the key. |
| PATCH | `/api/web-search` | `{ enabled?, builtin? }` | Turn web search, or only the built-in search, on or off. |
| PUT, PATCH, DELETE | `/api/web-search/providers/:id` | | Add, change or remove a search tool. |
| POST | `/api/web-search/try` | `{ query }` | Run one search now. |

## Tool log

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/toollog` | Any | `?agent=<id>&only=approval\|failed` | The latest 300 calls in chats you can see (admins: all), including `requestId` for Composio calls. |
| GET | `/api/toollog/verify` | Any | | `{ ok, count, brokenAt? }` |

## Engines, models and settings

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/engines` | Any | | Each engine, whether its image is installed, its version, its agents and any install job. |
| POST | `/api/engines/:id/install` | Admin | | Starts `docker build` for the engine image. Poll `/api/engines` for the job log. |
| GET | `/api/providers` | Any | | Model providers, with `hasKey` instead of the key. |
| PUT | `/api/providers/:id` | Admin | `{ kind, baseUrl?, apiKey?, models?, label? }` | Creates or updates. `kind`: `openai-compatible`, `anthropic`, `openai`. Leaving out `apiKey` keeps the stored key. |
| DELETE | `/api/providers/:id` | Admin | | Also deletes its key. |
| POST | `/api/providers/:id/test` | Admin | | Lists the provider's models. `{ ok, detail, models? }` |
| GET | `/api/usage` | Any | | This month's total, the limit and cost per agent. |
| GET | `/api/settings` | Any | | `{ workspace, monthlyLimitCents, memoryPaused, sandboxMemory, publicPagesEnabled, startersEnabled, browserEnabled, browserIdleMin, browserMax, browserAvailable, browserReason, browserEgressMode, browserDockerAvailable, browserImage, autoApprovalsEnabled, alwaysAskRules }` |
| PUT | `/api/settings` | Admin | `{ workspace?, monthlyLimitCents?, sandboxMemory?, publicPagesEnabled?, startersEnabled?, browserEnabled?, browserIdleMin?, browserMax?, autoApprovalsEnabled?, alwaysAskRules?, resetAlwaysAskRules? }` | `sandboxMemory` like `2g` or `512m`. `publicPagesEnabled` (default `true`) controls public page share links workspace-wide. `startersEnabled` (default `true`) controls first-message starter tasks in new direct chats. `browserIdleMin`: 1 to 120; `browserMax`: 1 to 10. `autoApprovalsEnabled` (default `true`) lets builders switch agents to **Work on its own**. `alwaysAskRules` is up to 100 `{ id, kind: "tool" \| "tag", value, label? }` rules that always show an approval card even in Work on its own mode; `resetAlwaysAskRules: true` restores presets. |
| POST | `/api/browser/build` | Admin | | Checks the hashed browser and proxy Docker images and starts a background build immediately if missing or outdated. Returns `{ ok, image }`. |
| GET | `/api/mail` | Admin | | Outgoing SMTP settings without the password (`configured`, `source`, `host`, `port`, `secure`, `username`, `hasPassword`, `fromName`, `fromEmail`, `updatedAt`). |
| PUT | `/api/mail` | Admin | `{ host, port?, secure?, username?, password?, fromName?, fromEmail }` | Saves SMTP settings to the database (password encrypted in the vault; omitting `password` keeps the saved one). |
| DELETE | `/api/mail` | Admin | | Removes saved database SMTP settings (falls back to environment variables if set). |
| POST | `/api/mail/test` | Admin | | Sends a test email to the signed-in admin's address. Returns `{ ok: true, to }` or `{ ok: false, error }`. Rate limited. |
| GET | `/api/oauth/providers` | Admin | | Lists Google and Microsoft OAuth configuration (never the client secret), including the exact `redirectUrl` (`<origin>/api/oauth/<provider>/callback`). |
| PUT | `/api/oauth/providers/:provider` | Admin | `{ clientId, clientSecret?, tenant?, enabledLogin?, allowedDomains?, autoJoin? }` | Saves or updates `google` or `microsoft` OAuth app credentials (client secret is write-only and encrypted in the vault). Leaving out `clientSecret` keeps the stored secret. |
| DELETE | `/api/oauth/providers/:provider` | Admin | | Removes the `google` or `microsoft` OAuth configuration. |

## Chat apps (Slack, Microsoft Teams and Telegram)

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/bridges` | Admin | | Slack bridges with `status` and `error`. |
| POST | `/api/bridges` | Admin | `{ chatId, channel, botToken, appToken }` | Stores both tokens in the vault and starts the Slack bridge. Returns `{ id, started, error? }`. |
| POST | `/api/bridges/slack/channels` | Admin | `{ botToken }` | The channels this token can see, for the setup form. The token is not stored. |
| PATCH | `/api/bridges/:id` | Admin | `{ enabled }` | |
| DELETE | `/api/bridges/:id` | Admin | | |
| GET | `/api/chat-apps` | Any | | Slack and Teams: `{ hosted, slack: { available, link }, teams: { available, link } }`. `available` is false when self-hosted or when CircleChat Cloud does not offer the app. `link.own` is true for your own Slack app. Only admins get channels, errors and the Teams app links. |
| POST | `/api/chat-apps/slack/connect` | Admin (session) | | Returns the Slack page `{ url }` to open. |
| POST | `/api/chat-apps/slack/own` | Admin (session) | `{ botToken, appToken }` | Self-hosted: connects your own Slack app over Socket Mode. Checks both tokens with Slack, puts them in the vault and returns the same as `GET /api/chat-apps`. |
| GET | `/api/chat-apps/slack/finish` | Admin (session) | `?ticket=` | Slack sends the browser back here. The ticket works once, only for the admin who started. |
| GET | `/api/chat-apps/slack/channels` | Admin | | Public channels, and private ones the bot is in. |
| POST | `/api/chat-apps/teams/code` | Admin (session) | | A one-time `{ command, expiresAt }` to send to the bot in Teams. |
| PUT | `/api/chat-apps/:app` | Admin | `{ agentId?, channels?, dm? }` | `app` is `slack` or `teams`. `channels` is a list of Slack channel ids. |
| DELETE | `/api/chat-apps/:app` | Admin | | Disconnects and deletes the token. Chats stay. |
| POST | `/api/chat-apps/events` | Signed by CircleChat Cloud | | Hosted only. HMAC-SHA256 of `v0:<timestamp>:<body>` with the hosting secret, at most 5 minutes old. |
| GET | `/api/telegram/bots` | Any | | Connected Telegram bots with live `status` (`connecting`, `connected`, `rejected`, `unreachable`, `stopped`), `error`, and `links` filtered to chats you can see. Never returns bot tokens. |
| POST | `/api/telegram/bots` | Builder | `{ token }` | Validates the BotFather token with `getMe`, stores it encrypted in the vault, and starts long polling. At most 3 bots per workspace. |
| DELETE | `/api/telegram/bots/:id` | Builder | | Stops polling, removes all linked chats for this bot and deletes its token from the vault. |
| POST | `/api/telegram/bots/:id/link-code` | Builder (chat member) | `{ chatId }` | Generates a single-use 15-minute `/link <code>` command to link a Telegram chat to `chatId`. At most 20 linked chats per bot. |
| GET | `/api/telegram/link-codes/:code` | Builder (chat member) | | Returns `{ code, botId, chatId, used, expired, bridgeId, expiresAt }`. |
| DELETE | `/api/telegram/links/:id` | Builder (chat member) | | Unlinks a linked Telegram chat. |

## Agent mailbox

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/agents/:id/mailbox` | Chat member or Builder | | Returns `{ mailbox, policies, oauthProviders }` for that agent (`mailbox` is `null` if none or if a member cannot see the delivery chat). Includes `authKind` (`"password"` or `"oauth_microsoft"`), `hasPassword`, `hasOAuthTokens`, `oauthReauthRequired`, `receivedToday`, `sentToday` and `lastErrorAdvice`. Never returns passwords or OAuth tokens. |
| POST | `/api/agents/:id/mailbox/oauth/start` | Builder (chat member) | `{ provider?, action?, chatId?, instruction?, folder?, mode?, allowFrom?, markRead?, allowNewEmail?, filterFrom?, filterSubject? }` | Starts OAuth 2.0 PKCE mailbox sign-in (`provider`: `"microsoft"`, `action`: `"connect" \| "convert" \| "reauth"`). Returns `{ url }`, or 400 with `needsSetup: true` if the workspace's Microsoft OAuth app is not configured. |
| PUT | `/api/agents/:id/mailbox` | Builder (chat member) | `{ chatId, address, username?, password?, imapHost, imapPort, imapSecure?, smtpHost, smtpPort, smtpSecure?, folder?, mode?, allowFrom?, markRead?, allowNewEmail?, allowPrivateNet?, allowInsecure?, instruction?, filterFrom?, filterSubject? }` | Connects or updates the agent's mailbox (max 5 per workspace; agent must be in `chatId`). Refuses loopback, private and link-local hosts unless self-hosted with `allowPrivateNet: true`. OAuth mailboxes keep their verified address and pinned hosts. |
| POST | `/api/agents/:id/mailbox/test` | Builder | same connection fields plus optional `provider` (`"gmail" \| "outlook" \| "fastmail" \| "icloud" \| "yahoo" \| "other"`), or empty to test saved mailbox | Checks IMAP login and SMTP login (using XOAUTH2 for OAuth mailboxes) and returns `{ ok, imap: { ok, detail, advice? }, smtp: { ok, detail, advice? } }`. When either check fails, `advice` gives a provider-specific `{ code, summary, fix }`. |
| POST | `/api/agents/:id/mailbox/pause` | Builder (chat member) | | Pauses mailbox polling/IDLE. |
| POST | `/api/agents/:id/mailbox/resume` | Builder (chat member) | | Resumes mailbox polling/IDLE, resets failure streak and marks chat pause notices resumed. Refused with 400 if an OAuth mailbox requires signing in again. |
| PUT | `/api/agents/:id/mailbox/policies` | Builder (chat member) | `{ policies: { "<tool>": "allow" \| "ask" \| "block" } }` | Sets sending/reading policies for `email_reply`, `email_send`, `email_list` and `email_get`. |
| DELETE | `/api/agents/:id/mailbox` | Builder (chat member) | | Stops the mailbox and removes its config, messages and policies. |

## Workspace data and hosting

| Method | Path | Role | Body or query | Notes |
|---|---|---|---|---|
| GET | `/api/workspace/export` | Owner | | Downloads the full export as `.tar.gz`. See [Deployment](deployment.md#backups). |
| POST | `/api/workspace/delete` | Owner | `{ password, confirm }` | `confirm` must be the workspace name. Deletes everything and returns the server to first-run setup. Not available on hosted installs. |
| any | `/api/hosting/*` | Admin | | Hosted installs only: forwarded to the control plane with the instance secret added on the server (never the `chat-apps` paths). `GET /api/hosting/` may include optional `payment_failed_until` (ISO timestamp) and `resize_running` (boolean) fields for admin notices, `GET /api/hosting/plan-preview/<plan>` answers with the question before an upgrade (`lines`, and `prorationDate` for a yearly plan), and `POST /api/hosting/plan` starts the move and passes through `409` with the reason when it can't start. |
| GET | `/api/search` | Any | `?q=` (at least 2 characters) | `{ agents, chats, pages, messages, tasks }` from chats you can see. Letters match with and without their marks: `zurek` finds `Żurek`. Messages match body text and attached file names, and include `files` when present. |

## Built-in agent tools (MCP)

Every agent session receives these built-in CircleChat tools over `/mcp/:token` (all default to Allow and are recorded in the tool log):

| Tool | Arguments | Notes |
|---|---|---|
| `chat_history` | `{ limit?, around? }` | Up to 100 recent messages in the current chat, or messages around a message id in a chat the agent is a member of. |
| `chat_search` | `{ query, scope?: "this" \| "mine", from?, to?, author?, limit? }` | Multi-word case-insensitive search (up to 20 hits, default 8) over text, plan and hand-off summaries in the current chat or all chats the agent belongs to. Never returns messages from chats the agent is not in. |
| `chat_post` | `{ text }` | Posts an interim progress update to the chat. |
| `chat_attach` | `{ path, caption?, as_is? }` | Sends a regular file or image from inside the agent's home or work folder (including `~/...`) to this chat as an interim attachment message. Refuses an Excel file whose formulas have no saved results, unless `as_is` is true. |
| `chat_file` | `{ name? }` | Copies a file sent in the current chat to the agent's inbox folder. Lists the files without `name`. |
| `list_agents` | `{}` | Lists agents in the current chat, then the others in the workspace. |
| `handoff` | `{ agent, message, files? }` | Hands work to another agent (up to 5 hops). It answers in this chat when it is in it, or else its answer comes back to the agent that asked. `files` are copied to its inbox folder. |
| `remember` | `{ text, scope? }` | Saves a team, chat or agent memory. |
| `recall` | `{ query? }` | Searches memories visible to the agent in this chat. Notes with any of the words, best match first. |
| `forget` | `{ id }` | Forgets one of those memories. People can bring it back in Memory. |
| `propose_plan` | `{ title, steps }` | Posts a plan checklist and creates tasks. |
| `task_list` | `{ scope?, done? }` | Lists tasks. `scope`: `this` (default) or `mine`. |
| `task_create` | `{ title, assignee?, description?, priority? }` | Creates a task in the current chat. |
| `task_get` | `{ taskId }` | Reads a task's details, description, priority and comments (in chats the agent belongs to). |
| `task_update` | `{ id, status?, title?, assignee?, description?, priority? }` | Updates a task. `assignee` is `me` (the person who asks), or a person or agent in the chat. |
| `task_delete` | `{ id }` | Deletes a task. |
| `task_comment` | `{ taskId, body }` | Adds a Markdown comment to a task in a chat the agent belongs to. |
| `schedule_create` | `{ name, prompt, cron?, at?, watch?, tz?, until? }` | Creates a repeating schedule (`cron`, 5 numeric fields, weekday/month names or macros; min 5 min), one-off reminder (`at`, ISO date-time or natural forms like `"tomorrow 15:30"`, `"15:30"`, `"9am"`, `"in 30 minutes"`), or page change watch (`watch`). Defaults to the requester's time zone and normalizes common zone aliases. Follows autonomy (`ask` asks first). |
| `schedule_list` | `{}` | Lists schedules and page watches in the current chat with their id, schedule, next run and state. |
| `schedule_update` | `{ id, name?, prompt?, cron?, at?, watch?, tz?, until?, enabled?, skip?, unskip? }` | Updates, pauses or resumes a schedule or page watch this agent created in the current chat. `skip` leaves out one date of a repeating schedule (`2026-12-30`, in its time zone; several with commas), `unskip` takes it back. Follows autonomy (`ask` asks first). |
| `schedule_delete` | `{ id }` | Deletes a schedule or page watch this agent created in the current chat. Follows autonomy (`ask` asks first). |
| `page_create` | `{ title, body, icon?, scope? }` | Creates a living page, posts a page card in the current chat, and returns the page id and `/pages/<id>` link. |
| `page_update` | `{ pageId, body?, title?, note? }` | Replaces a page's body and/or title, saves a new version and posts an update card. |
| `page_append` | `{ pageId, text }` | Appends Markdown text to a page the agent can see. |
| `page_replace_section` | `{ pageId, heading, text }` | Replaces a section from that Markdown heading to the next heading of the same or higher level. Errors if missing or duplicated. |
| `page_get` | `{ pageId }` | Reads a page's full body, metadata and comments (chats the agent is in plus workspace pages). |
| `page_list` | `{ query? }` | Lists active pages visible to the agent. |
| `page_comment` | `{ pageId, body }` | Adds a comment to a page the agent can see. |
| `skill_list` | `{ query? }` | Lists the skills this agent may use. |
| `skill_read` | `{ name }` | Returns the steps of a skill and copies its files into the agent's home folder. |
| `skill_save` | `{ name, title, description, body, files?, reason? }` | Asks to add or change a skill. Always posts a card, whatever the autonomy level or policy is, and only a builder or admin can save it. Refused when the work was not started by a person in the workspace, and when the text looks like it has a secret. |
| `email_list` | `{ query?, limit? }` | Agent mailbox tool (in the mailbox's delivery chat, default Allow): lists delivered emails. |
| `email_get` | `{ emailId }` | Agent mailbox tool (default Allow): reads a delivered email (wrapped as untrusted data). |
| `email_reply` | `{ emailId, body, attach? }` | Agent mailbox tool (default Ask): replies in-thread strictly to the original sender with `In-Reply-To`/`References`. |
| `email_send` | `{ to, subject, body, attach? }` | Agent mailbox tool (default Ask): sends a new email (up to 5 recipients) only when "Allow new emails" is enabled on the mailbox. |
| `browser_open` | `{ url, newTab? }` | Opens a public `http:` or `https:` URL in the agent's browser. |
| `browser_back`, `browser_reload`, `browser_tabs`, `browser_switch_tab`, `browser_close_tab` | `{ tab? }` | Navigation and tab management (up to 10 tabs). |
| `browser_read` | `{ mode?: "outline" \| "text" }` | Reads the page as numbered refs (`e1`, `e2`, ...) or plain text, wrapped as untrusted data. Password and vault-filled values are never returned. |
| `browser_click`, `browser_type`, `browser_select`, `browser_press`, `browser_scroll`, `browser_hover`, `browser_wait` | `{ ref?, text?, value?, key?, direction?, amount?, for?, seconds?, submit? }` | Page interaction tools. Clicking/typing/selecting/pressing follow autonomy (`ask` asks first; `act`/`auto` run freely). Password text is never logged. |
| `browser_upload` | `{ ref, path }` | Uploads a file from the agent's own home folder (no symlinks, max 50 MB). Asks a person by default. |
| `browser_screenshot` | `{ fullPage?, toChat? }` | Saves a PNG to the agent's home and optionally attaches it to the chat. Refuses if a vault-filled password is revealed as plain text. |
| `browser_ask_person` | `{ reason }` | Posts a card in chat with an Open browser button and waits until a person gives control back (up to 10 minutes). |
| `login_list` | `{}` | Lists saved website logins shared with this agent (names, hosts, usernames, `hasTotp`; never secrets). |
| `browser_fill_login` | `{ loginId, submit? }` | Fills username and password straight from the vault on matching `https:` host or subdomain (handles two-step forms). Asks a person on first use per agent and login. |
| `browser_fill_code` | `{ loginId }` | Fills the current RFC 6238 2FA code straight into the focused or detected OTP field on matching `https:` host or subdomain. Never returns the code. |
| `app_tool_search` | `{ query, app? }` | Searches enabled tools across Composio catalog connections granted to this agent in this chat (default Allow). |
| `app_tool_run` | `{ tool, arguments? }` | Runs a granted Composio catalog tool found with `app_tool_search` under the same grants, Allow/Ask/Block policy, approval cards and tool log rules as directly loaded tools. |
| `app_connect` | `{ app, reason? }` | Posts a connect card, or says that the app is ready here. Only when a person in CircleChat started the work. |
| `app_list_connected` | `{}` | Names of the connected apps and whether the agent can use them here. |
| `agent_create` | `{ name, job, instructions, reason?, replaces? }` | Posts a card for a new agent. |
| `agent_update` | `{ agent?, name?, job?, instructions?, reason? }` | Posts a card with the change. Without changes, returns the current setup. |

## Websocket

Connect to `/ws` with the session cookie, `?token=<session token or API key>`, or `Authorization: Bearer <token>`. The server sends `{ "type": "hello" }` and then JSON events, only for chats you can see. It pings every 25 seconds. Browser clients may send `{ "type": "presence", "visible": true | false }` so Web Push alerts pause while a CircleChat tab is visible.

For live browser viewing and human control, connect to `/ws/browser/:agentId` (optional `?mode=panel|thumb`, default `panel`) using the same authentication, for people in the chat the browser was last used in. This is checked again for every frame, event and input: when the agent goes on in a chat you are not in, you get a `stopped` status and no more frames. The server sends JSON `{ "type": "status", "status": ... }`, `{ "type": "actions", "actions": [...] }`, `{ "type": "action", "action": ... }` (plain-English tool action events with viewport coordinates; typed text is strictly omitted for password and vault-filled fields) and raw binary JPEG screencast frames (~15 fps adaptive JPEG in `panel` mode, ~2 fps compact in `thumb` mode, dropping frames for slow viewers), and accepts `{ "type": "mode", "mode": "panel" | "thumb" }`, `{ "type": "take_control" }`, `{ "type": "release_control" }` and `{ "type": "input", "event": ... }`.

| Event `type` | Fields |
|---|---|
| `message` | `chatId`, `message` |
| `message_updated` | `chatId`, `message` (for example an approval card, plan card or browser help card that changed) |
| `reaction` | `chatId`, `messageId`, `emoji`, `userId`, `added`, `reactions` (`[{ emoji, count, names }]`) |
| `chat` | `chat` (created, renamed or members changed) |
| `agent_renamed` | `agentId`, `name`, `handle` (to everyone; the list of agents and the server's own chat names follow) |
| `typing` | `chatId`, `agentId`, `on`, and `stop: true` when a service's agent takes a stop. `GET /api/chats/:id/typing` → `{ typing: [{ agentId, stop? }] }`: the ones that are on now. |
| `agent_status` | `agentId`, `status` (busy or idle for everyone; the detail and `chatId` only for people in that chat, and a status with no chat keeps its detail for admins only) |
| `agent_activity` | `agentId`, `chatId`, `entry`, `append?` (an entry with no chat, engine output outside any turn, goes to admins only) |
| `approval` | `approval` |
| `task` | `chatId`, `task` |
| `task_comment` | `chatId`, `taskId`, `comment` (a new or deleted comment on a task, or a question with its new answer) |
| `memory` | `memory` |
| `delivery` | `delivery` |
| `mention` | `chatId`, `userId`, `message`: to that person only, just added to a chat whose earlier message named them (see [A mention of someone not in the chat](#a-mention-of-someone-not-in-the-chat)) |
