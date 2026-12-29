import { describe, expect, test } from "bun:test";
import { adaptRemoteCommandArgs } from "./capability-adapters";

describe("adaptRemoteCommandArgs", () => {
  test("preserves the runner when a host only supports the default model profile", () => {
    const options = {
      command: "workspace_update_agent_model_favorites",
      modelFavoriteProfiles: false,
    };
    const target = {
      runnerId: crypto.randomUUID(),
      runtimeKind: "codex",
      providerId: "codex",
      modelId: "gpt-6.3-astra",
    };
    const edit = (runtimeProfileId: string) => ({
      change: { target: { ...target, runtimeProfileId }, favorite: true },
    });
    expect(adaptRemoteCommandArgs({ ...options, args: edit("codex") })).toEqual({
      change: { target, favorite: true },
    });
    const args = edit("codex:work");
    expect(() => adaptRemoteCommandArgs({ ...options, args })).toThrow(
      "This host does not support per-profile favorite models.",
    );
    expect(adaptRemoteCommandArgs({ ...options, args, modelFavoriteProfiles: true })).toBe(args);
  });
});
