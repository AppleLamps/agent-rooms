import assert from "node:assert/strict";
import { test } from "node:test";
import { describeError } from "../lib/log.ts";

test("logged errors keep the database code and a short message, not the detail", () => {
  const error = Object.assign(new Error("duplicate key value\n violates unique constraint \"messages_pkey\""), {
    code: "23505",
    detail: "Key (room_id, id)=(secret room content) already exists.",
  });
  const logged = describeError(error);
  assert.deepEqual(logged, {
    name: "Error",
    code: "23505",
    message: "duplicate key value violates unique constraint \"messages_pkey\"",
  });
  assert.ok(!JSON.stringify(logged).includes("secret room content"));
  assert.equal(describeError(new Error("x".repeat(1000))).message.length, 300);
  assert.deepEqual(describeError(new TypeError("boom")), { name: "TypeError", message: "boom" });
});
