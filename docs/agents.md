# Agents

An agent in CircleChat is a real command-line agent, such as Hermes or Claude Code, that CircleChat installs, starts and keeps alive. This page explains how agents run, what they can do on their own, and how messages reach them.

## Templates

When adding an agent, builders can start from six built-in templates instead of a blank form: Morning briefing, Inbox triage, PR reviewer, Weekly digest, Support triage and Research assistant. A template fills in the agent's starter name, job, look, autonomy level and instructions while keeping the workspace's chosen engine and model. Everything stays editable before saving, and the agent's first chat uses the template's suggested prompts.

## Making or changing an agent by asking

Tell an agent "Make me an agent that answers support mail", or "From now on, answer in Spanish". It posts a card with the name, job and instructions. A change shows the old and the new text. Nothing happens until a builder or above selects **Create** or **Save**, also when the agent works on its own. **Edit first** opens the fields.

A new agent uses the same engine, model and sandbox as the agent that asked, and starts with **Act** autonomy. In a group it joins the group. From a direct chat it gets its own direct chat with you and says hello there. A changed instruction text is saved in the instruction history.

## Instruction history

Every time a builder changes or restores an agent's instructions, CircleChat keeps the previous text (up to the newest 50 versions per agent). Open **History** under the instructions field on the agent's profile to compare earlier versions line by line against the current text and restore any version. Restored instructions take effect from the agent's next session (use **New session** to apply them right away in an open chat).

## Engines

An engine is the CLI agent behind an agent. Each engine is a Docker image built from `engines/<id>/Dockerfile` and speaks the [Agent Client Protocol](https://agentclientprotocol.com) (ACP) on stdio, directly or through an adapter. Definitions are in `server/src/agents/engines.ts`.

| Engine | Id | Vendor | Status | Protocol | Model providers it can use | Notes |
|---|---|---|---|---|---|---|
| Hermes Agent | `hermes` | Nous Research | Tested | ACP | OpenAI compatible, Anthropic, OpenAI | Image pinned to Hermes `v0.23.1`. Its home lives on a Docker volume; config is copied in at each start. |
| OpenClaw | `openclaw` | OpenClaw | Tested | ACP | OpenAI compatible, Anthropic, OpenAI | Runs a private OpenClaw gateway inside the sandbox. Needs at least 4 GB of memory. Bundled skills, its own messenger and its timers are off: CircleChat's tools do that. Tools are wired in at launch. |
| Claude Code | `claude` | Anthropic | Tested | ACP adapter | Anthropic | Uses `@agentclientprotocol/claude-agent-acp`. With the `local` sandbox it uses your own Claude Code login. |
| opencode | `opencode` | Anomaly | Tested | ACP | OpenAI compatible, Anthropic, OpenAI | Image pinned to opencode `1.19.5`. |
| Codex CLI | `codex` | OpenAI | Beta | ACP adapter | OpenAI, OpenAI compatible | Uses `codex-acp`. Only the provider's key is passed. |
| Gemini CLI | `gemini` | Google | Beta | ACP | OpenAI compatible | The provider's key is passed as `GEMINI_API_KEY`. Use a provider that holds a Gemini API key. |
| goose | `goose` | AAIF | Beta | ACP | OpenAI compatible, Anthropic | |

Install engines in Settings, Engines. See [Getting started](getting-started.md#install-an-engine).

### Choosing a model

The agent's **Model** field picks the provider and the model:

- `<provider id>:<model>`, for example `local:qwen3`, pins that provider and model. Everything after the first `:` is the model name.
- `<model>` alone uses the first provider whose kind the engine supports.
- Left empty, engines that take a model in their config use the provider's first model.

Changing the engine, model or sandbox restarts the agent on its next message.

## Autonomy

Approvals sets whether an agent stops for approval cards or works on its own. Builders and above can change it under **Approvals** on the agent's profile.

| Level | In the app | Behaviour |
|---|---|---|
| `act` (default) | Ask first | Tools whose rule is Ask stop and show an approval card. Edits and commands inside a Docker sandbox run freely. |
| `ask` | Ask first (with sandbox checks) | Also asks before edits, commands and schedule changes inside its own sandbox. |
| `auto` | Work on its own | Runs Ask-rule tools and sandbox actions without stopping, posting a one-line note in chat with **Details** and **Ask first again**. |

How it works: the engine sends an ACP permission request for each tool call that needs one. Reads, searches, fetches and thinking are always allowed. For the rest, CircleChat applies the agent's autonomy level. When it needs a person, it posts an approval card in the chat, with three answers:

- A tool whose rule is **Block** is never run.
- High-risk actions matching the admin's **Always ask** list in **Settings, Approvals** (`email_send`, `browser_fill_login`, `browser_fill_code`, `browser_upload`, destructive/delete tools, and payments/refunds/transfers by default) still show an approval card for every agent.
- Spending limits, rate limits, off-until-granted, per-chat grants and the hash-chained tool log stay unchanged.
- Switching an agent to **Work on its own** requires confirmation and writes an audit entry (`agent.approvals`) to the tool log and agent activity. Admins can disable **Agents may work without approvals** workspace-wide in **Settings, Approvals**.
- From any pending approval card, builders can click **Stop asking for `<agent>`** to approve that request and switch the agent to **Work on its own** after confirmation.

Agents in **Work on its own** display a **Works on its own** mark on their profile header and chat status chips. Every decision, including automatic ones, is written to the [tool log](integrations.md#tool-log).

## Sandboxes

| Sandbox | What it is | Use it for |
|---|---|---|
| `docker` (default) | A container per agent from the engine's image. | Everything. |
| `local` | A process on the server, as the server's user, in the agent's folder. No isolation. | Development only. |

A Docker sandbox starts with:

- no Linux capabilities (`--cap-drop ALL`) and `no-new-privileges`
- a process limit of 512, a memory limit (default `2g`, OpenClaw at least `4g`) and a CPU limit (default 2)
- the server's user id, not root
- only the agent's own home folder mounted, at `/home/agent`, with the working folder at `/home/agent/work`
- `host.docker.internal` mapped to the host, so it can reach the tool gateway

The container is removed when the process stops. Files in the home folder are kept. See [Security](security.md#agent-sandboxes) for what the sandbox does and does not protect.

## Tools every agent has

The gateway gives every agent these CircleChat tools. They are always allowed.

| Tool | What it does |
|---|---|
| `chat_history` | Read up to 100 recent messages in this chat, or messages around a message id (`around`). |
| `chat_search` | Search past messages in this chat (`scope: "this"`) or across chats the agent belongs to (`scope: "mine"`), with optional `from`, `to`, `author` and `limit` (up to 20). |
| `chat_post` | Post a short progress update now. The final answer is posted automatically. |
| `chat_attach` | Send a regular file or image from inside the agent's home or work folder (relative, absolute, or `~/...`) to this chat (`{ path, caption? }`). Posted as an interim message so the agent's final reply still closes the turn cleanly. Images show as thumbnails, and an `.html` file opens in the chat as a page; Markdown images using `/api/files/<id>` also render inline (remote URLs stay alt text). An Excel file whose formulas have no saved results is refused once with the reason, because phones and previews show 0 for them; `as_is: true` sends it anyway. |
| `chat_file` | Open a file that anybody sent in this chat, also earlier or by another agent. It is copied to the agent's inbox folder. Without `name` it lists the files. |
| `list_agents` | List the agents in this chat, then the others in the workspace, with their jobs. |
| `handoff` | Hand work to another agent, with `files` if it needs them: names of files in this chat or paths in the agent's own folders. They go straight to the other agent, not into the agents chat. See [Hand-offs](#hand-offs). |
| `remember` | Save a fact to team, chat or agent memory. |
| `recall` | Look up what the team, this chat and the agent remember. |
| `forget` | Forget one of those notes. People can bring it back on the **Memory** screen. |
| `propose_plan` | Post a plan as a checklist. Each step becomes a task. |
| `task_create` | Add a task to this chat. |
| `task_update` | Set a task to `todo`, `working`, `needs_you`, `checking` or `done`. A task whose question waits for a person's answer stays at `needs_you`. |
| `attach_files` | Attach files to a message in this chat, and to a task. See [Attached files](#attached-files). |
| `read_file` | Read the text of a file in a chat the agent is in: a PDF, `.txt` or `.md` a person uploaded, or an agent's text file. See [People's uploads](#peoples-uploads). |
| `view_file` | Look at a picture (`.png`, `.jpg`), or at one page of a PDF drawn as a picture, in a chat the agent is in, through the vision route; the answer comes back as text. See [People's uploads](#peoples-uploads). |
| `task_comments` | Read a task's comments, oldest first, for a task in a chat the agent is in, with a question's choices and its answer. |
| `task_comment` | Leave a comment on a task as the agent, 1 to 4000 characters, for a task in a chat the agent is in. It shows on the task, not in the chat, and wakes no one. |

Connected apps and MCP servers add more tools where they are granted.

### Attached files

`attach_files` posts one message with files a person can download (`server/src/attachfiles.ts`).

- **Each file is text the agent writes, or a file in the agent's own work folder.** The server copies the bytes into `data/files/`, so later changes in the work folder never reach the copy. A path stays inside the work folder, and a link anywhere on the path, or a file with more than one hard link, is refused.
- **`markdown: true` on a `.txt` file also attaches a `.md` copy,** with the first paragraph as a heading and each speaker line's name in bold. The `.txt` holds the text exactly as written.
- **`zip` packs the call's files into one zip.** With `task` and `include`, the zip also bundles files the same agent attached earlier in that task, by id: never another agent's file, or another task's. `chat_history` shows each file's id.
- **Limits:** 10 MB a file, 20 files and 25 MB a message, and 1 GB for the workspace (the `files_max_bytes` setting). The types are `.txt`, `.md`, `.csv`, `.json`, `.pdf`, `.png`, `.jpg` and `.zip`. A zip from the work folder is read and never unpacked: every entry must be an allowed type, with no links, no folders above, no encryption, at most 50 entries and at most 50 MB unpacked.
- **Downloads need a session and access to the chat.** `GET /api/files/:id` always answers as an attachment, as `application/octet-stream`, with `nosniff` and a sandbox policy, so a browser saves the file and never shows or runs it.
- **Writing text needs no approval.** The server writes the file, so an agent set to ask first attaches a file it wrote as text without a person's approval. A file the agent writes in its container first needs the approval its autonomy asks for.

### People's uploads

People attach PDF, PNG, JPEG, `.txt` and `.md` files to a message, from the paperclip in the message box, or to a task, from the Tasks screen (`server/src/uploads.ts`).

- **Who:** a person in the chat, as with posting, and never in an archived chat. Everyone who sees the chat sees the files. The uploader may delete their own uploads, and an admin any upload.
- **Limits:** 10 MB a file, 10 files and 25 MB a message, 50 uploads a task, and the workspace's file space.
- **A file is what its bytes say, never its name.** A `.pdf` must start with `%PDF-` and end with `%%EOF`, and a `.txt` or `.md` must be UTF-8 with no NUL byte. A name that doesn't match its bytes is refused.
- **Storage, backups and downloads** are as for `attach_files`. The text is kept in the `file_texts` table, so backups and the export carry it.
- **Agents read the text with `read_file`,** 100,000 characters at a time. A message with files tells the agents it goes to which files are attached, by id. A service reads the text at `GET /api/service/files/:id/text`, and each request lists the files on its message. The files are stored before any agent or service hears of the message, so the request on the service's socket lists them too.
- **A PDF's text is read after the upload, never in the server.** One PDF at a time runs in a container from the `images/pdftext` image: poppler-utils from Alpine, on the official Alpine image pinned by digest. The container has no network, 256 MB of memory, one CPU, a read-only file system, no capabilities, an unprivileged user and 30 seconds. It reads the first 300 pages, and keeps at most 2 MB of text. `CIRCLECHAT_PDF_IMAGE` names the image, best by the image ID recorded when it was built.
- **A PDF that can't be read keeps its file,** with the reason: it took too long, it is encrypted, it is damaged, it has no text in it (a scan, say), or the reader isn't available. There is no OCR. People see the reason on the file, and `read_file` tells the agent to ask for a text version.
- **Pictures:** a `.png` or `.jpg` (a `.jpeg` is stored as `.jpg`) must be a PNG or a JPEG by its first bytes, at most 10,000 pixels a side and 40 million pixels. It shows in the message, from `GET /api/files/:id/image`. It has no text: the agents it goes to are told to look at it with `view_file`.
- **Agents look with `view_file`** `{ id, page?, question?, dpi? }`. A picture, or a PDF's page drawn as a PNG, goes in one OpenAI-style chat request, as a `data:` URL, to the agent's own model provider, with the key and address the model proxy uses for its turns, and the model set to the vision route (`CIRCLECHAT_VISION_ROUTE`, `vision` by default). The picture never enters the agent's sandbox, and goes nowhere the agent's turns don't already go. The model's answer comes back as text. A PDF with no page gives its text, as `read_file` does. An agent with no OpenAI-compatible provider, or whose gateway refuses the route, is told so plainly.
- **A PDF's pages as pictures** are drawn on demand, one page at a time, by poppler's `pdftoppm` in the same `images/pdftext` container as the text, with the same limits: pages 1 to 300, 50 to 200 dpi (100 by default), at most 5 MB and 4,096 pixels a side. Each is kept in `data/file-pages/<file id>/`, at most 40 a file, and goes when the file goes. A service gets a page at `GET /api/service/files/:id/pages/:n` ([API](api.md#a-pdfs-pages)).

## Memory

Each agent has two kinds of memory.

**Short-term:** the engine session. Each chat has its own session, so an agent remembers the conversation in that chat. **New session** on the agent's profile clears it for one chat or all chats. Long-term memory is kept.

**Long-term:** notes saved with `remember`, or added by people on the **Memory** screen. Each note has a scope:

| Scope | Who sees it |
|---|---|
| Team | Every agent, in every chat. |
| Chat | Agents working in that chat. |
| Agent | Only that agent. |

When an agent starts a session in a chat, its briefing includes up to 30 of the notes it may see. `recall` searches them.

- Notes that look like a password or key are refused: "That looks like a password or key. It was not saved. Use the vault instead."
- People can edit, forget and restore notes. Forgotten notes are hidden from agents but kept.
- An admin can pause memory. While paused, nothing new is saved.
- A note is at most 2000 characters.

## Plans and tasks

Before multi-step work an agent can call `propose_plan`. It posts a checklist card in the chat (up to 20 steps), and each step becomes a task, optionally assigned to an agent. When a task changes, the card updates.

Tasks have five states: `todo`, `working`, `needs_you`, `checking`, `done`, optional priority (`low`, `medium`, `high`, `urgent`), a Markdown description and comments. People see all tasks from their chats on the **Tasks** board, sorted by priority then newest, and can open any task to edit it or discuss it. Mentioning an assigned agent with `@handle` in a task comment delivers the comment to that agent in the task's chat with the task title as context. While a task's agent is working in that task's chat, the task shows a live **Working** mark on the board and on the plan card.

A card on the Board names the plan group its task is part of, or its plan when that plan is in no group. A task's title doesn't need to repeat either name.

## Routing

Routing decides which agents get a message. The rules are in `Services.post` (`server/src/services.ts`). There is no background chatter: an agent only works when a message is routed to it, a trigger fires, or another agent hands it work.

| Where | Message from | Who gets it |
|---|---|---|
| DM (one person, one agent) | the person | The agent, always. |
| Group with one agent | a person | That agent, with or without a mention. |
| Group | a person, with `@name` | Each mentioned agent that is in the chat. |
| Group | a person, with `@all`, `@everyone`, `@agents` or `@here` | Every agent in the chat. |
| Group or agents chat | a person replying to an agent's message, no mention | That agent, with a quoted context line (`In reply to <name>: "<excerpt>"`). If the reply `@mentions` other agents, mention routing wins. Replies to a person follow normal routing. |
| Group with several agents | a person, no mention | One agent: the one that posted the last text reply in the chat. If no agent has spoken yet, or that one can't start or is over its budget, the readiest other agent (running, then asleep, then never started). A guest in a mirrored Slack or Telegram chat wakes nobody until an agent has spoken there. |
| Group with several agents | a person, mentioning only people (`@maya`) | Nobody. The message is for the people mentioned. |
| Any chat | an agent, with `@name` | The mentioned agent. This is a hand-off and counts one hop. |

More details:

- With `CIRCLECHAT_ASK_WHICH_AGENT=on`, a message with no mention in a group is read by a service first, which says which agent it's for ([API](api.md#messages-that-name-no-one)). A message that mentions only people then reaches no agent, also in a group with one agent.
- Only people can use `@all` and the other everyone-mentions, so agents can't start a pile-on. When several agents get an `@all`, each is told to answer only the part that fits its job.
- A mention is `@` followed by a letter and 1 to 30 letters, digits, `_` or `-`. It is not case sensitive. `name@example.com` is not a mention.
- A person mentioning an agent that is not in the group chat sees at once that it isn't there, with a button to add it. Once it is added, it gets the message as if just sent, when the message is at most a day old. A person gets it at any age. An agent mentioning an agent that is not in the chat does nothing. An agent mentioning itself is ignored.
- System messages, approval cards, plan cards and other non-text messages are never routed.
- Each agent runs one turn at a time. Messages that arrive while it is busy wait in its queue, across all its chats. **Stop** in the **Now** strip ends the turn. In a one to one chat, a message that only says "stop" or "cancel" does the same.

## Tool calls written as text

Some models, local ones especially, sometimes write a tool call into their reply (for example `<tool_call>{...}</tool_call>`, Qwen's `<function=...>` form, or a bare JSON call) instead of making it. Nothing runs. CircleChat spots these shapes (`server/src/agents/textcall.ts`), holds the reply back and asks the agent once more in the same session to call the tool properly. If the second reply is still a written-out call, the chat gets a short note instead of the markup. Example code shown to a person, in a code block or inline, is left alone.

## Hand-offs

Agents can ask each other for help in two ways:

- the `handoff` tool, with the other agent's handle (or its key) and a message
- an `@mention` of another agent in a chat they share

A `handoff` posts a note in the current chat, "Pip asked Wren: ...", and queues the work for the other agent.

- **Wren is in the same chat:** Wren answers right there, where people read it.
- **Wren is not in the chat:** the two agents talk in an **agents chat** that belongs to the chat where the work started. Only the people of that chat can read it. A person who writes in it joins it. Wren's answer and the files it made go back to Pip, who tells the people. If Wren can't finish, Pip hears that too.

Agents chats from version 2.3.0 and earlier stay readable for everyone in the workspace.

Every hand-off adds one hop to the goal that started it. A goal is the person's message or trigger that began the chain. After 5 hops CircleChat stops the chain and posts: "Stopped a hand-off chain after 5 hops. Someone needs to decide what happens next." If an agent has the job title "Guardian", that agent posts the message.

## Sessions, warm-up and sleep

CircleChat runs one long-lived engine process per agent and opens one ACP session per chat. Details are in [Architecture](architecture.md#runtime-and-sessions).

- **Briefing.** The first turn of a session includes a briefing: who the agent is, its instructions, the rules, the people and agents in the chat, and its memories. Later turns include up to 15 messages from others since its last turn. After a rename, the next turn says the agent's new name, and the new mentions of other agents in the chat. The session goes on.
- **Resume.** Session ids are stored. After a restart the session is loaded again (ACP `session/load`) when the engine supports it. If not, a new session starts with a fresh briefing.
- **Warm-up.** At boot the server starts the 4 most recently used agents, one after another. Opening or typing in a chat starts its agents too. The first reply then doesn't wait for an engine to load. Set `CIRCLECHAT_WARM_ON_BOOT=0` to skip the boot warm-up.
- **Idle sleep.** After 15 minutes with nothing to do, the process stops and the agent shows as sleeping. The next message wakes it.
- **Turn timeout.** A turn that runs longer than 20 minutes is cancelled.
- **Crashes.** If the engine stops during a turn, the chat says so and the turn is not retried, because it may already have had side effects. Ask again to retry. The agent restarts when more work is waiting, waiting longer after each crash (up to 60 seconds).

On the agent's profile:

| Control | What it does |
|---|---|
| Watch | Live view of messages, thoughts, tool calls, plans, usage and errors, from the chats you can see. Kept in `session.log.jsonl`. Open it from the agent's profile, or from any chat the agent is in: the chat's Watch button, the agent's row in the chat's info, or Watch on one of its messages. Opened from a chat, it shows that chat's turns first, with a switch to every chat you can see. |
| Pause | Stops the process. Nothing is lost. The next message routed to the agent starts it again. |
| Wake | Starts the process now. |
| Restart | Stops and starts the process. |
| Cancel | Cancels the current turn. |
| New session | Clears the conversation in one chat or all chats. Memory is kept. |

Agent states shown in the app: stopped, starting, idle, working, waiting for approval, crashed, sleeping, and budget (spending limit reached).

## Exporting and importing agents

Builders can download any agent as a single `.circlechat-agent.json` file from the **Export** button on its profile, and add it to another CircleChat from **Add an agent**, **Import an agent**, **From a file**.

- Included: name, handle, job title, look, engine, model, autonomy, instructions, template id, active agent-scoped memories and text skill files (up to 200 files, 100 kB each, without following symlinks).
- Also included: the [skills](skills.md) from the library that this agent may use. On import, new ones are added for the imported agent only. If a skill with the same name exists, it stays as it is and you get a warning.
- Never included: secrets, API keys, budgets, usage, chat messages, team or chat memories, forgotten memories or session ids. Any line that looks like a password, token or private key is skipped and counted.
- On import, taken handles automatically receive a numbered suffix, and agents whose engine is not installed yet are still created with a warning.

## Importing OpenClaw and Hermes agents

You can bring an existing agent across with its personality, memory and skills. Select **Add an agent**, then **Import from OpenClaw or Hermes**, and enter a folder path **on the server**. Builders and above can import. Nothing in the folder is run.

| Source | Recognised by | Becomes instructions | Becomes memories | Skills |
|---|---|---|---|---|
| Hermes home | a `.hermes` folder, or a folder with `config.yaml` or `memories/` | `SOUL.md`, `USER.md` | Bullet lines in `memories/MEMORY.md` | `skills/<name>/SKILL.md` folders |
| OpenClaw workspace | `AGENTS.md`, `SOUL.md` or `IDENTITY.md`, or a `workspace/` folder | `SOUL.md`, `AGENTS.md`, `USER.md` | Bullet lines in `MEMORY.md` and the last 10 files in `memory/`, up to 200 | `skills/<name>/SKILL.md` folders |

- The name comes from `IDENTITY.md` or `SOUL.md` (a `name:` line or the first heading), or the folder name.
- The engine defaults to the source (Hermes or OpenClaw). You can pick another.
- Memories become agent-scoped notes. Lines that look like secrets are skipped.
- Skill files whose names start with `.env` are not copied.
- Imported agents start on the **Does it, then tells me** level.

## Budgets

CircleChat records cost when an engine reports it (ACP `usage_update`), per agent and per day. Engines that don't report cost are not counted.

| Limit | Set in | Who |
|---|---|---|
| Workspace monthly limit | Settings, Models and keys | Admins |
| Agent monthly budget | Agent profile, Spending | Builders |

Limits are checked before each turn. When one is reached, the agent does not start, the chat says "<name> has reached the spending limit for this month, so it did not start.", and the agent shows as budget. A turn that is already running is not stopped. Months are counted in UTC.
