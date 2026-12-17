// SPDX-License-Identifier: AGPL-3.0-only
// Slack, on or off for the server (server/src/slack.ts). Off, Settings hides the Slack bridge's page,
// and the server leaves Slack out of the apps catalog and refuses it.

let on = true;
/** Set once at boot, from GET /api/state's slack (absent on an older server: on, as before). */
export const setSlack = (v: "on" | "off" | undefined) => {
  on = v !== "off";
};
/** Whether Slack is on on this server. */
export const slackOn = () => on;
