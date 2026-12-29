# What is off in RecursicaChat

RecursicaChat is built on CircleChat 2.3. These parts of it are off in the code, on every server. No setting, no
admin and no environment variable turns one on. The list the server uses is [`server/src/off.ts`](../server/src/off.ts).

- **Agents:** their own browser, web search, page watches, mailboxes, saved website logins, skills, pages, setup
  cards, schedules set from a chat, check-ins, templates, and "Work on its own".
- **Apps:** Telegram, the Slack and Teams apps, the app catalog and its events, push notifications.
- **Signing in:** OAuth, invitations by mail, password links and personal API keys. People sign in as before.
- **Between agents:** an agent may start or stop another one, for work a person asked for. This server can't see that
  request behind an agent's message, and has no "Undo" for it, so by itself it wakes nobody. A service that drives an
  agent hears of the message, a "stop" too, and applies the rule. CircleChat's own hand-off tool is off.
- **Schedules and webhooks:** end dates, one-off times, time zones, quiet runs, the last day of the month, switching
  off by itself after five failed runs, starting the agent early, and handing it everything a webhook was sent. A
  request that names one of the new fields is refused.
- **Tasks:** priority and description, and an agent giving a task to a person. The board's own fields stay as they are.
- **The agents' images** are the ones from before.
- **Approvals:** an agent waits for the answer on its card, as before. A stop, or a turn that runs out of time, closes
  the card, and a yes after that runs nothing.
- **Answers:** an agent's remarks about its steps stay in the answer.
- **A message without an @** goes to the agent that spoke last in that chat, or to nobody. The agent
  answers it; it isn't told that it may keep silent.
- **By itself:** the server answers no old message once an agent runs again, deletes no uploads, and opens no port for
  agents that `CIRCLECHAT_AGENT_LISTEN` doesn't name. After a pause or a restart of an agent, the message it worked on
  has ended.

The web app is the one from before too. Upstream's new screens are in the repository, but nothing opens them, and
its tests for these parts are in `test/off` and `e2e/off`, which aren't run. Other pages in this folder that come
from CircleChat may describe a part that is off here.

## New, and on

These came with 2.3 and work by themselves, for agents that the server runs itself. An agent that a service drives has
none of them.

- **Private files stay private.** Before each turn, files from a chat that the readers of this one can't all open are
  moved out of the agent's folder, and they come back later. For a file from before the update, the server looks for the
  chat it was sent in. When it finds none, the file stays where it is and can be used in every chat, as before. If the
  files can't be sorted, the agent gives no answer and the chat says so.
- **A message's files** are copied into the agent's inbox folder.
- **A start that failed** is tried once more. **An OpenClaw answer that broke off** goes on once, in the same session.
- **A chain between agents** ends after five steps, and the chat says so. That is as before, for every agent.

## Before a part is turned on

- **Mailboxes:** not before `mailparser` is newer than 3.15.10. That version, and the packages it uses to read mail
  (`html-to-text`, `htmlparser2`, `domutils`), have known faults of high severity. While mailboxes are off, no mail
  reaches them.

## Known, and not repaired here

After a sign-out on another device, no new messages arrive on an open page, but what was on it stays until somebody
clicks or reloads. The page needs a small change for that, which comes with the chat screen.
