import { describe, expect, test } from "bun:test";
import { adaptRemoteCommandArgs } from "./capability-adapters";
import { RemoteConnectionError } from "./transport";

const RUNNER_ID = "00000000-0000-4000-8000-000000000001";

const captureRemoteError = (run: () => void): RemoteConnectionError => {
  try {
    run();
  } catch (error) {
    if (error instanceof RemoteConnectionError) return error;
    throw error;
  }
  throw new Error("Expected RemoteConnectionError to be thrown.");
};

describe("adaptRemoteCommandArgs", () => {
  test("strips default runtimeProfileId fields on legacy hosts", () => {
    const adapted = adaptRemoteCommandArgs({
      command: "workspace_session_start",
      args: {
        runnerId: RUNNER_ID,
        runtimeKind: "codex",
        runtimeProfileId: "codex",
        nested: { runtimeProfileId: "claude", keep: true },
        items: [{ runtimeProfileId: "opencode", id: 1 }],
      },
      compactHistory: false,
      runtimeProfiles: false,
    });
    expect(adapted).toEqual({
      runnerId: RUNNER_ID,
      runtimeKind: "codex",
      nested: { keep: true },
      items: [{ id: 1 }],
    });
  });

  test("rejects non-default custom runtimeProfileId on legacy hosts instead of retargeting", () => {
    const error = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "runtime_restart",
        args: { runtimeKind: "claude", runtimeProfileId: "claude-work" },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(error.failure.code).toBe("capability_missing");
  });

  test("strips SetOrClear default and clear runtimeProfileId patches on legacy workspace settings saves", () => {
    for (const command of [
      "workspace_save_settings_snapshot",
      "workspace_preview_settings_snapshot_runtime",
    ]) {
      const adapted = adaptRemoteCommandArgs({
        command,
        args: {
          snapshot: {
            workspaces: {
              ws1: {
                checkout: { runnerId: RUNNER_ID, expectedRepoPath: "/repo" },
                defaultModel: {
                  type: "set",
                  value: {
                    runtimeKind: "codex",
                    runtimeProfileId: { type: "set", value: "codex" },
                    providerId: "openai",
                    modelId: "gpt-5",
                  },
                },
                namingModel: {
                  type: "set",
                  value: {
                    runtimeKind: "claude",
                    runtimeProfileId: { type: "clear" },
                    providerId: "anthropic",
                    modelId: "claude-sonnet",
                  },
                },
                agentDefaults: {
                  create: {
                    spec: {
                      runtimeKind: "opencode",
                      runtimeProfileId: "opencode",
                      providerId: "openai",
                      modelId: "gpt-5",
                    },
                  },
                  update: {
                    build: {
                      runtimeKind: "codex",
                      runtimeProfileId: { type: "set", value: "codex" },
                      modelId: "gpt-5.4",
                    },
                    qa: {
                      runtimeProfileId: { type: "set", value: "claude" },
                    },
                    planner: {
                      runtimeProfileId: { type: "clear" },
                    },
                  },
                },
              },
            },
          },
        },
        compactHistory: false,
        runtimeProfiles: false,
      });

      expect(adapted).toEqual({
        snapshot: {
          workspaces: {
            ws1: {
              checkout: { runnerId: RUNNER_ID, expectedRepoPath: "/repo" },
              defaultModel: {
                type: "set",
                value: {
                  runtimeKind: "codex",
                  providerId: "openai",
                  modelId: "gpt-5",
                },
              },
              namingModel: {
                type: "set",
                value: {
                  runtimeKind: "claude",
                  providerId: "anthropic",
                  modelId: "claude-sonnet",
                },
              },
              agentDefaults: {
                create: {
                  spec: {
                    runtimeKind: "opencode",
                    providerId: "openai",
                    modelId: "gpt-5",
                  },
                },
                update: {
                  build: {
                    runtimeKind: "codex",
                    modelId: "gpt-5.4",
                  },
                  qa: {},
                  planner: {},
                },
              },
            },
          },
        },
      });
    }
  });

  test("rejects SetOrClear named runtimeProfileId patches on legacy hosts with capability_missing", () => {
    for (const patch of [
      {
        defaultModel: {
          type: "set",
          value: {
            runtimeKind: "codex",
            runtimeProfileId: { type: "set", value: "codex-work" },
          },
        },
      },
      {
        agentDefaults: {
          update: {
            build: {
              runtimeProfileId: { type: "set", value: "codex-work" },
            },
          },
        },
      },
    ]) {
      const error = captureRemoteError(() =>
        adaptRemoteCommandArgs({
          command: "workspace_save_settings_snapshot",
          args: {
            snapshot: {
              workspaces: {
                ws1: {
                  checkout: { runnerId: RUNNER_ID, expectedRepoPath: "/repo" },
                  ...patch,
                },
              },
            },
          },
          compactHistory: false,
          runtimeProfiles: false,
        }),
      );
      expect(error.failure.code).toBe("capability_missing");
    }
  });

  test("rejects cross-kind runtimeProfileId mismatches instead of silently stripping", () => {
    const directError = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "workspace_session_start",
        args: { runtimeKind: "claude", runtimeProfileId: "codex" },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(directError.failure.code).toBe("invalid_protocol");
    expect(directError.message).toContain('"codex"');
    expect(directError.message).toContain('"claude"');

    const patchError = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "workspace_save_settings_snapshot",
        args: {
          snapshot: {
            workspaces: {
              ws1: {
                checkout: { runnerId: RUNNER_ID, expectedRepoPath: "/repo" },
                defaultModel: {
                  type: "set",
                  value: {
                    runtimeKind: "claude",
                    runtimeProfileId: { type: "set", value: "codex" },
                  },
                },
              },
            },
          },
        },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(patchError.failure.code).toBe("invalid_protocol");
    expect(patchError.message).toContain('"codex"');
    expect(patchError.message).toContain('"claude"');
  });

  test("does not accept SetOrClear runtimeProfileId objects on non-settings commands", () => {
    const error = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "workspace_session_start",
        args: { runtimeKind: "codex", runtimeProfileId: { type: "clear" } },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(error.failure.code).toBe("capability_missing");
  });

  test("adapts args directly without bypassing when sibling fields hold non-JSON values", () => {
    const timestamp = new Date("2026-01-01T00:00:00.000Z");

    expect(
      adaptRemoteCommandArgs({
        command: "workspace_session_start",
        args: {
          runtimeKind: "codex",
          runtimeProfileId: "codex",
          timestamp,
        },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    ).toEqual({
      runtimeKind: "codex",
      timestamp,
    });

    const error = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "workspace_session_start",
        args: {
          runtimeKind: "codex",
          runtimeProfileId: "codex-work",
          timestamp,
        },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(error.failure.code).toBe("capability_missing");
  });

  test("rejects valid and malformed runtimeProfiles settings patches on legacy hosts", () => {
    for (const runtimeProfiles of [{ remove: ["claude-work"] }, { unknownField: true }, "bad"]) {
      const error = captureRemoteError(() =>
        adaptRemoteCommandArgs({
          command: "workspace_save_settings_snapshot",
          args: { snapshot: { global: { runtimeProfiles } } },
          compactHistory: false,
          runtimeProfiles: false,
        }),
      );
      expect(error.failure.code).toBe("capability_missing");
    }
  });

  test("rejects runtime_executables_check with profiles on legacy hosts", () => {
    const error = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "runtime_executables_check",
        args: { mode: "validate", profiles: [{ id: "codex-work", runtimeKind: "codex" }] },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(error.failure.code).toBe("capability_missing");
  });

  test("rejects non-empty usageSourceId and strips null usageSourceId on legacy hosts", () => {
    const error = captureRemoteError(() =>
      adaptRemoteCommandArgs({
        command: "usage_report_read",
        args: { usageSourceId: "claude-work" },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    );
    expect(error.failure.code).toBe("capability_missing");

    expect(
      adaptRemoteCommandArgs({
        command: "usage_report_read",
        args: { range: "7d", usageSourceId: null },
        compactHistory: false,
        runtimeProfiles: false,
      }),
    ).toEqual({ range: "7d" });
  });

  test("preserves runtimeProfileId fields when the remote host supports runtime profiles", () => {
    const args = {
      snapshot: {
        workspaces: {
          ws1: {
            checkout: { runnerId: RUNNER_ID, expectedRepoPath: "/repo" },
            defaultModel: {
              type: "set",
              value: {
                runtimeKind: "codex",
                runtimeProfileId: { type: "set", value: "codex-work" },
              },
            },
          },
        },
      },
    };
    expect(
      adaptRemoteCommandArgs({
        command: "workspace_save_settings_snapshot",
        args,
        compactHistory: false,
        runtimeProfiles: true,
      }),
    ).toBe(args);
  });

  test("adapts favorite profile IDs when the remote host lacks model.favorite_profiles.v1", () => {
    const defaultFavoriteArgs = {
      favorites: [
        {
          runtimeKind: "codex",
          runtimeProfileId: "codex",
          providerId: "codex",
          modelId: "gpt-6.3-astra",
        },
      ],
    };
    expect(
      adaptRemoteCommandArgs({
        command: "workspace_update_agent_model_favorites",
        args: defaultFavoriteArgs,
        compactHistory: false,
        runtimeProfiles: true,
        modelFavoriteProfiles: false,
      }),
    ).toEqual({
      favorites: [{ runtimeKind: "codex", providerId: "codex", modelId: "gpt-6.3-astra" }],
    });

    const namedFavoriteArgs = {
      favorites: [
        {
          runtimeKind: "codex",
          runtimeProfileId: "codex:work",
          providerId: "codex",
          modelId: "gpt-6.3-astra",
        },
      ],
    };
    expect(() =>
      adaptRemoteCommandArgs({
        command: "workspace_update_agent_model_favorites",
        args: namedFavoriteArgs,
        compactHistory: false,
        runtimeProfiles: true,
        modelFavoriteProfiles: false,
      }),
    ).toThrow("This host does not support per-profile favorite models.");

    expect(
      adaptRemoteCommandArgs({
        command: "workspace_update_agent_model_favorites",
        args: namedFavoriteArgs,
        compactHistory: false,
        runtimeProfiles: true,
        modelFavoriteProfiles: true,
      }),
    ).toBe(namedFavoriteArgs);
  });
});
