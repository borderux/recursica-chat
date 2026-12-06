// SPDX-License-Identifier: AGPL-3.0-only
// An engine's version as people read it (screens/Agent.tsx): the name and version, such as
// "Example Engine v1.2.3", with an image digest ("@sha256:…") left for the hover, never cut off mid-hash.
// Pure, so the tests can run it.

/** The version to show, and the full one for the hover ("" when they're the same). */
export function engineVersion(version: string): { shown: string; full: string } {
  const v = version.trim();
  const at = v.indexOf("@");
  if (at > 0) return { shown: v.slice(0, at), full: v };
  // only a digest: its first 12 characters, the rest on hover
  const digest = /^(sha256:)?([0-9a-f]{12})[0-9a-f]{20,}$/i.exec(v);
  if (digest) return { shown: digest[2], full: v };
  return { shown: v, full: "" };
}

/** "Example Engine v1.2.3": the engine's name and its version as shown. */
export const engineLabel = (name: string, version: string) => {
  const { shown } = engineVersion(version);
  return shown ? `${name} ${shown}` : name;
};
