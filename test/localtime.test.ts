// SPDX-License-Identifier: AGPL-3.0-only
// Time markers (web/src/localtime.ts): a program marks a time in a message, {time:…} or {date:…} in UTC,
// and each reader sees it in their own zone, said in a friendly way, with the full date and zone on hover.
import { test } from "node:test";
import assert from "node:assert/strict";
import { friendlyTime as friendly, markTime, plainTimes as plain, splitTimes } from "../web/src/localtime.ts";

// some builds of Intl put a narrow no-break space before AM and PM: compare with plain spaces
const spaces = (s: string) => s.replace(/\s/g, " ");
const friendlyTime = (...a: Parameters<typeof friendly>) => {
  const f = friendly(...a);
  return { text: spaces(f.text), title: spaces(f.title) };
};
const plainTimes = (...a: Parameters<typeof plain>) => spaces(plain(...a));

const NY = { timeZone: "America/New_York", locale: "en-US" };
const TOKYO = { timeZone: "Asia/Tokyo", locale: "en-US" };
// Saturday 2026-12-05, 9:00 PM in New York; Sunday 2026-12-06, 11:00 AM in Tokyo
const NOW = Date.parse("2026-12-06T02:00:00Z");
const at = (iso: string) => Date.parse(iso);

test("a time says today, yesterday or tomorrow in the reader's zone, else its day", () => {
  const r = { ...NY, now: NOW };
  assert.equal(friendlyTime(at("2026-12-06T01:23:00Z"), "time", r).text, "today at 8:23 PM");
  assert.equal(friendlyTime(at("2026-12-04T14:05:00Z"), "time", r).text, "yesterday at 9:05 AM");
  assert.equal(friendlyTime(at("2026-12-06T15:00:00Z"), "time", r).text, "tomorrow at 10:00 AM");
  assert.equal(friendlyTime(at("2026-12-03T19:10:00Z"), "time", r).text, "Dec 3 at 2:10 PM");
  assert.equal(friendlyTime(at("2025-12-03T19:10:00Z"), "time", r).text, "Dec 3, 2025 at 2:10 PM", "another year shows it");
});

test("the same moment reads differently in another zone", () => {
  const ms = at("2026-12-06T01:23:00Z");
  assert.equal(friendlyTime(ms, "time", { ...NY, now: NOW }).text, "today at 8:23 PM");
  assert.equal(friendlyTime(ms, "time", { ...TOKYO, now: NOW }).text, "today at 10:23 AM");
  assert.equal(friendlyTime(at("2026-12-05T13:00:00Z"), "time", { ...TOKYO, now: NOW }).text, "yesterday at 10:00 PM", "the day is the reader's day");
  assert.equal(friendlyTime(at("2026-12-05T13:00:00Z"), "time", { ...NY, now: NOW }).text, "today at 8:00 AM");
});

test("a day alone has no clock; the hover has the full date, time and zone", () => {
  const r = { ...NY, now: NOW };
  assert.equal(friendlyTime(at("2026-12-06T01:23:00Z"), "date", r).text, "today");
  assert.equal(friendlyTime(at("2026-12-03T19:10:00Z"), "date", r).text, "Dec 3");
  const title = friendlyTime(at("2026-12-06T01:23:00Z"), "time", r).title;
  assert.match(title, /Saturday, December 5, 2026/);
  assert.match(title, /8:23:00 PM/);
  assert.match(title, /Eastern Standard Time/);
});

test("markers in text: plain words, or runs for a line; a marker that isn't a real time stays", () => {
  const r = { ...NY, now: NOW };
  const text = "Person A approved the map of Week plan, {time:2026-12-06T01:23:00Z}.";
  assert.equal(plainTimes(text, r), "Person A approved the map of Week plan, today at 8:23 PM.");
  assert.equal(plainTimes("Due {date:2026-12-03T19:10:00.000Z}", r), "Due Dec 3");
  assert.equal(plainTimes("{time:2026-13-01T00:00Z} {time:2026-02-30T00:00:00Z} {time:2026-12-06T01:23:00}", r), "{time:2026-13-01T00:00Z} {time:2026-02-30T00:00:00Z} {time:2026-12-06T01:23:00}", "month 13, Feb 30 and no Z stay as written");
  assert.deepEqual(splitTimes(text), [{ text: "Person A approved the map of Week plan, " }, { kind: "time", iso: "2026-12-06T01:23:00Z", ms: at("2026-12-06T01:23:00Z") }, { text: "." }]);
  assert.deepEqual(splitTimes("no times here"), [{ text: "no times here" }]);
  assert.equal(markTime("2026-12-06T01:23Z"), at("2026-12-06T01:23:00Z"), "seconds are optional");
});
