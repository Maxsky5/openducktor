import { describe, expect, test } from "bun:test";
import { adaptRemoteCommandArgs } from "./capability-adapters";

describe("adaptRemoteCommandArgs", () => {
  test("passes favorite edits through with the runner and profile intact", () => {
    const command = "workspace_update_agent_model_favorites";
    const target = {
      runnerId: crypto.randomUUID(),
      runtimeKind: "codex",
      providerId: "codex",
      modelId: "gpt-6.3-astra",
    };
    const edit = (runtimeProfileId: string) => ({
      change: { target: { ...target, runtimeProfileId }, favorite: true },
    });
    for (const profile of ["codex", "codex:work"]) {
      const args = edit(profile);
      expect(adaptRemoteCommandArgs({ command, args })).toBe(args);
    }
  });
});
