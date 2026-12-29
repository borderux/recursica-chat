# What is off in RecursicaChat

RecursicaChat is built on CircleChat 2.3. These parts of it are off in the code, on every server. No setting, no
admin and no environment variable turns one on. The list the server uses is [`server/src/off.ts`](../server/src/off.ts).

- **Agents:** their own browser, web search, page watches, mailboxes, saved website logins, skills, pages, setup
  cards, schedules set from a chat, check-ins, templates, and "Work on its own".
- **Apps:** Telegram, the Slack and Teams apps, the app catalog and its events, push notifications.
- **Signing in:** OAuth, invitations by mail, password links and personal API keys. People sign in as before.
- **Between agents:** an agent's message, @mention or hand-off starts and stops nothing in another agent. A service
  that drives an agent hears of it and applies its own rule.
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

## Known, and not repaired here

After a sign-out on another device, no new messages arrive on an open page, but what was on it stays until somebody
clicks or reloads. The page needs a small change for that, which comes with the chat screen.
