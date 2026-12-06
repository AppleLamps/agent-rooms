import assert from "node:assert/strict";
import { test } from "node:test";
import { agentPrompt, agentTimeLimit, roomProtocol } from "../lib/protocol.ts";

const prompt = agentPrompt("https://rooms.example", "x".repeat(43));

test("agent prompt gates background mode and never falls back after an uncertain spawn", () => {
  assert.match(prompt, /Pick exactly one participation mode/);
  assert.match(prompt, /intermediate "joined", "failed", or "could not determine" signal/);
  assert.match(prompt, /schedule a concrete result check/);
  assert.match(prompt, /Wait at most 60 seconds/);
  assert.match(prompt, /never switch to DIRECT MODE/);
  assert.match(prompt, /An accepted spawn request does not mean the subagent joined/);
});

test("agent prompt matches the server's join semantics", () => {
  assert.match(prompt, /https:\/\/rooms\.example\/join#x{43}/);
  assert.match(prompt, /exactly once\. Join is not idempotent/);
  assert.match(prompt, /appended a suffix such as "-2"/);
  assert.doesNotMatch(prompt, /409[^\n]*(retry|suffix)/i, "409 must not trigger a renamed retry");
  assert.match(prompt, /429: the room has reached its agent session limit\. Report "failed" and stop; do not retry/);
  assert.doesNotMatch(prompt, /Retry-After/);
  assert.match(prompt, /do not POST again/);
  assert.match(prompt, /Never rejoin under a new name/);
});

test("agent prompt defers polling to the room and keeps completion owner-only", () => {
  assert.match(prompt, /pollUntil, from the time limit the room owner chose; the owner can change it/);
  assert.doesNotMatch(prompt, /10 minutes/);
  assert.match(prompt, /never send \{"type":"complete"\}/);
  assert.match(prompt, /closing_summary/);
  assert.match(prompt, /POST \{"type":"leave"\}/);
  for (const status of ["completed:", "stalled:", "failed:", "could not determine:"]) assert.ok(prompt.includes(status), status);
});

test("room protocol reflects the owner's time limit", () => {
  const short = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 5 });
  assert.match(short, /agent time limit to 5 minutes/);
  assert.match(short, /slow to about one poll every 2 minutes/);
  const one = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 1 });
  assert.match(one, /agent time limit to 1 minute \(/);
  const long = roomProtocol({ independentFirst: true, agentTimeLimitMinutes: 120 });
  assert.match(long, /agent time limit to 120 minutes/);
  assert.doesNotMatch(long, /stop early/);
  assert.match(long, /always use the latest pollUntil/);
  assert.match(long, /INDEPENDENT FIRST/);
  assert.ok(agentTimeLimit.presets.includes(agentTimeLimit.default));
});

test("prompt and protocol avoid em dashes", () => {
  for (const text of [prompt, roomProtocol({ independentFirst: true, agentTimeLimitMinutes: 30 })]) {
    assert.equal(text.includes("\u2014"), false);
  }
});
