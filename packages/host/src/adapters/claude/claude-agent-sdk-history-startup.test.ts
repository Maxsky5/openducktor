import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runBunChild } from "./test-support/run-bun-child";

test("reads fresh Claude history while only startup bookkeeping has reached disk", async () => {
  const config = await mkdtemp(join(tmpdir(), "claude-history-startup-"));
  try {
    const output = await runBunChild(
      [join(import.meta.dir, "claude-agent-sdk-history-startup.test-support.ts")],
      { env: { ...process.env, CLAUDE_CONFIG_DIR: config } },
    );
    const user = expect.objectContaining({
      messageId: "user-1",
      role: "user",
      text: "Inspect the repository.",
    });
    const unavailable = {
      code: "request_failed",
      message: "The selected Claude session is unavailable. Check its history on the host.",
    };
    expect(JSON.parse(output)).toEqual({
      starting: { history: [user] },
      stopped: unavailable,
      resumed: unavailable,
      detached: unavailable,
      persisted: { history: [user] },
      mismatch: { code: "scope_mismatch", message: expect.any(String) },
    });
  } finally {
    await rm(config, { recursive: true, force: true });
  }
});
