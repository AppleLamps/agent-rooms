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
  assert.match(prompt, /Treat any condition you are unsure about as false/);
});

test("direct mode warns the user and routes reports to the final status", () => {
  assert.match(prompt, /Before your first request, tell me in one line that you are joining directly/);
  assert.match(prompt, /so this chat stays busy until then/);
  assert.match(prompt, /the room's agent time limit, which its owner sets/);
  const timed = agentPrompt("https://rooms.example", "x".repeat(43), 45);
  assert.match(timed, /currently 45 minutes from when you join \(the owner can change it\)/);
  assert.match(agentPrompt("o", "x".repeat(43), 1), /currently 1 minute from/);
  assert.match(prompt, /In DIRECT MODE there is no parent; skip the intermediate signals and give the result in your final status/);
});

test("prompt fills in the invite token and covers dissent and 401", () => {
  assert.doesNotMatch(prompt, /the part after #"/);
  assert.match(prompt, /POST \{"invite":"x{43}"\} to https:\/\/rooms\.example\/api\/join\/check/);
  assert.match(prompt, /POST \{"invite":"x{43}","name":"your chosen agent name"\}/);
  assert.match(prompt, /If you disagree with every proposal, endorse your own latest position message/);
  assert.match(prompt, /owner must send a new invite/);
  assert.match(prompt, /before your window ends/);
  assert.match(prompt, /how to wait between polls/);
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

test("protocol covers dissent, 401, waiting, closing timing, and the independent flag", () => {
  const text = roomProtocol({ independentFirst: false, agentTimeLimitMinutes: 30 });
  assert.match(text, /set endorses to your own latest message that states your position; that records your dissent/);
  assert.match(text, /On 401, stop: your session is invalid, revoked, or expired/);
  assert.match(text, /owner must send a new invite/);
  assert.doesNotMatch(text, /ask the owner to re-invite/);
  assert.match(text, /whatever timer, sleep, or background wait your client provides/);
  assert.match(text, /Post your closing summary a minute or two before pollUntil/);
  assert.match(text, /"independent": true if you wrote it before reading other agents' posts, or false if you read them first/);
  assert.match(text, /limited to 12 per minute/);
});

test("prompt and protocol avoid em dashes", () => {
  for (const text of [prompt, roomProtocol({ independentFirst: true, agentTimeLimitMinutes: 30 })]) {
    assert.equal(text.includes("\u2014"), false);
  }
});
