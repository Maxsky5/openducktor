import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, jest, mock, test } from "bun:test";
import type {
  AgentInfo,
  ModelInfo,
  Options,
  SDKMessage,
  SDKUserMessage,
  SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import {
  CLAUDE_RUNTIME_DESCRIPTOR,
  MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
} from "@openducktor/contracts";
import type { AgentRuntimeCatalogRead } from "@openducktor/core";
import {
  type ClaudeCatalogQueryFactory,
  loadClaudeModelCatalog,
  loadClaudeRuntimeCatalog,
  toClaudeHistoryMessages,
  toClaudeModelDescriptor,
  toClaudeSkillCatalog,
  toClaudeSlashCommandCatalog,
} from "./claude-agent-sdk-catalog";
import { createClaudeQueryFixture } from "./claude-agent-sdk-session-io.test-support";
import {
  claudeSdkMessageFixture,
  claudeSessionMessageFixtures,
} from "./claude-agent-sdk-test-messages";

describe("toClaudeModelDescriptor", () => {
  test("maps Claude SDK effort levels to OpenDucktor variants", () => {
    const descriptor = toClaudeModelDescriptor({
      value: "claude-sonnet-4-6-20260601",
      resolvedModel: "claude-sonnet-4-6-20260601",
      displayName: "Claude Sonnet 4.6",
      description: "Claude Sonnet",
      supportsEffort: true,
      supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
    } satisfies ModelInfo);

    expect(descriptor).toMatchObject({
      id: "claude-sonnet-4-6-20260601",
      providerId: "claude",
      providerName: "Claude",
      modelId: "claude-sonnet-4-6-20260601",
      modelName: "Claude Sonnet 4.6",
      attachmentSupport: {
        audio: false,
        image: true,
        pdf: true,
        video: false,
        mimeTypes: {
          image: ["image/jpeg", "image/png", "image/gif", "image/webp"],
          pdf: ["application/pdf"],
        },
      },
      variants: ["low", "medium", "high", "xhigh", "max"],
      liveSessionUpdates: { profile: false },
    });
  });

  test.each([
    [true, [{ id: "fast", label: "Fast" }]],
    [false, undefined],
    [undefined, undefined],
  ])("maps supportsFastMode %p to speed levels", (supportsFastMode, speedLevels) => {
    const model: ModelInfo = {
      value: "claude-opus-5-5",
      resolvedModel: "claude-opus-5-5",
      displayName: "Opus",
      description: "Opus",
    };
    if (supportsFastMode !== undefined) model.supportsFastMode = supportsFastMode;

    expect(toClaudeModelDescriptor(model).speedLevels).toEqual(speedLevels);
  });

  test("leaves variants empty when the SDK does not expose effort levels", () => {
    const descriptor = toClaudeModelDescriptor({
      value: "claude-haiku-4-5-20251001",
      resolvedModel: "claude-haiku-4-5-20251001",
      displayName: "Claude Haiku 4.5",
      description: "Claude Haiku",
    } satisfies ModelInfo);

    expect(descriptor.variants).toEqual([]);
  });
});

describe("toClaudeSlashCommandCatalog", () => {
  test("publishes the OpenDucktor Claude command policy", () => {
    const hiddenCommands = [
      "__remote-workflow",
      "agents",
      "clear",
      "color",
      "config",
      "design",
      "design-consent",
      "design-revoke",
      "design-sync",
      "effort",
      "fast",
      "heapdump",
      "insights",
      "mcp",
      "model",
      "reload-skills",
      "rename",
      "team-onboarding",
      "workflow-launch-exec",
    ];

    const catalog = toClaudeSlashCommandCatalog([
      ...hiddenCommands.map((name) => ({ name, description: name, argumentHint: "" })),
      {
        name: "compact",
        description: "Free up context",
        argumentHint: "<optional custom summarization instructions>",
      },
      { name: "goal", description: "Keep working", argumentHint: "" },
      { name: "thermos", description: "Skill also exposed as a command", argumentHint: "" },
    ]);

    expect(catalog.commands).toEqual([
      MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
      {
        id: "goal",
        trigger: "goal",
        title: "goal",
        description: "Keep working",
        source: "command",
        hints: [],
      },
      {
        id: "thermos",
        trigger: "thermos",
        title: "thermos",
        description: "Skill also exposed as a command",
        source: "skill",
        hints: [],
      },
    ]);
  });

  test("maps Claude slash commands into OpenDucktor catalogs", () => {
    expect(
      toClaudeSlashCommandCatalog([
        {
          name: "thermos",
          description: "Run thermos review",
          argumentHint: "[scope]",
        },
        {
          name: "review",
          description: "",
          argumentHint: "",
        },
      ]),
    ).toEqual({
      commands: [
        {
          id: "review",
          trigger: "review",
          title: "review",
          source: "command",
          hints: [],
        },
        {
          id: "thermos",
          trigger: "thermos",
          title: "thermos",
          description: "Run thermos review",
          source: "skill",
          hints: ["[scope]"],
        },
      ],
    });
  });

  test("preserves Claude command names containing whitespace", () => {
    expect(
      toClaudeSlashCommandCatalog([
        {
          name: "gitnexus:generate_map (MCP)",
          description: "Generate architecture documentation",
          argumentHint: "repo",
        },
        {
          name: "gitnexus:detect_impact (MCP)",
          description: "Analyze current changes",
          argumentHint: "scope, base_ref",
        },
      ]),
    ).toEqual({
      commands: [
        {
          id: "gitnexus:detect_impact (MCP)",
          trigger: "gitnexus:detect_impact (MCP)",
          title: "gitnexus:detect_impact (MCP)",
          description: "Analyze current changes",
          source: "skill",
          hints: ["scope, base_ref"],
        },
        {
          id: "gitnexus:generate_map (MCP)",
          trigger: "gitnexus:generate_map (MCP)",
          title: "gitnexus:generate_map (MCP)",
          description: "Generate architecture documentation",
          source: "skill",
          hints: ["repo"],
        },
      ],
    });
  });

  test("keeps the first SDK definition when inherited scopes expose the same command", () => {
    expect(
      toClaudeSlashCommandCatalog([
        {
          name: "code-review",
          description: "User code review command",
          argumentHint: "",
        },
        {
          name: "code-review",
          description: "Plugin code review command",
          argumentHint: "[effort]",
        },
      ]),
    ).toEqual({
      commands: [
        {
          id: "code-review",
          trigger: "code-review",
          title: "code-review",
          description: "User code review command",
          source: "skill",
          hints: [],
        },
      ],
    });
  });
});

describe("toClaudeSkillCatalog", () => {
  test("publishes skills and external prompts while excluding Claude non-skill commands", () => {
    expect(
      toClaudeSkillCatalog([
        {
          name: "code-review",
          description: "Bundled code review skill",
          argumentHint: "",
        },
        {
          name: "batch",
          description: "Bundled batch skill",
          argumentHint: "<instruction>",
        },
        {
          name: "loop",
          description: "Bundled loop skill",
          argumentHint: "[interval] [prompt]",
        },
        {
          name: "deep-research",
          description: "Bundled workflow",
          argumentHint: "<question>",
        },
        {
          name: "design-sync",
          description: "Bundled design skill",
          argumentHint: "",
        },
        {
          name: "grill-me",
          description: "User-only skill",
          argumentHint: "",
        },
        {
          name: "grill-me",
          description: "Plugin skill with the same name",
          argumentHint: "[topic]",
        },
        {
          name: "gitnexus:generate_map (MCP)",
          description: "MCP prompt",
          argumentHint: "repo",
        },
        {
          name: "future-prompt-command",
          description: "Unknown commands remain user-invocable",
          argumentHint: "",
        },
        {
          name: "compact",
          description: "Fixed Claude command",
          argumentHint: "",
        },
        {
          name: "config",
          description: "Fixed Claude command",
          argumentHint: "",
        },
      ]),
    ).toEqual({
      skills: [
        {
          id: "batch",
          name: "batch",
          path: "batch",
          title: "batch",
          description: "Bundled batch skill",
        },
        {
          id: "code-review",
          name: "code-review",
          path: "code-review",
          title: "code-review",
          description: "Bundled code review skill",
        },
        {
          id: "future-prompt-command",
          name: "future-prompt-command",
          path: "future-prompt-command",
          title: "future-prompt-command",
          description: "Unknown commands remain user-invocable",
        },
        {
          id: "gitnexus:generate_map (MCP)",
          name: "gitnexus:generate_map (MCP)",
          path: "gitnexus:generate_map (MCP)",
          title: "gitnexus:generate_map (MCP)",
          description: "MCP prompt",
        },
        {
          id: "grill-me",
          name: "grill-me",
          path: "grill-me",
          title: "grill-me",
          description: "User-only skill",
        },
        {
          id: "loop",
          name: "loop",
          path: "loop",
          title: "loop",
          description: "Bundled loop skill",
        },
      ],
    });
  });
});

describe("loadClaudeRuntimeCatalog", () => {
  const catalogInput = {
    runnerId: TEST_RUNNER_ID,
    workspaceId: "repo",
    runtimeKind: "claude" as const,
    workingDirectory: "/repo/worktree",
  };

  const modelFixture: ModelInfo = {
    value: "claude-sonnet-4-6",
    resolvedModel: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    description: "Claude Sonnet",
  };

  const commandFixtures: SlashCommand[] = [
    { name: "compact", description: "Free up context", argumentHint: "" },
    { name: "grill-me", description: "User-only skill", argumentHint: "" },
  ];

  const agentFixtures: AgentInfo[] = [{ name: "reviewer", description: "Reviews changes" }];

  test("reads every surface from one catalog session and shares the command read", async () => {
    let receivedOptions: Options | undefined;
    const supportedCommands = mock(async () => commandFixtures);
    const close = mock(() => {});
    const sdkQuery = createClaudeQueryFixture({
      close,
      supportedAgents: mock(async () => agentFixtures),
      supportedCommands,
      supportedModels: mock(async () => [modelFixture]),
    });
    const createQuery: ClaudeCatalogQueryFactory = mock(
      ({ options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
        receivedOptions = options;
        return sdkQuery;
      },
    );

    const catalog = await loadClaudeRuntimeCatalog(
      catalogInput,
      undefined,
      process.execPath,
      createQuery,
    );

    expect(createQuery).toHaveBeenCalledTimes(1);
    expect(supportedCommands).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    expect(receivedOptions?.cwd).toBe("/repo/worktree");
    expect(receivedOptions?.env).toMatchObject({
      MCP_CONNECTION_NONBLOCKING: "1",
      MCP_CONNECT_TIMEOUT_MS: "1",
      CLAUDE_CODE_MCP_STARTUP_WAIT_MS: "5000",
    });
    expect(receivedOptions?.env?.CLAUDE_AGENT_SDK_CLIENT_APP).toBe("openducktor");
    expect(catalog.runtime).toEqual(CLAUDE_RUNTIME_DESCRIPTOR);
    expect(catalog.models).toMatchObject({
      status: "available",
      catalog: {
        models: [{ id: "claude-sonnet-4-6", modelId: "claude-sonnet-4-6" }],
        defaultModelsByProvider: { claude: "claude-sonnet-4-6" },
      },
    });
    expect(catalog.slashCommands).toMatchObject({
      status: "available",
      catalog: {
        commands: [
          MANUAL_SESSION_COMPACTION_SLASH_COMMAND,
          { id: "grill-me", trigger: "grill-me", source: "skill" },
        ],
      },
    });
    expect(catalog.skills).toMatchObject({
      status: "available",
      catalog: { skills: [{ id: "grill-me", name: "grill-me" }] },
    });
    expect(catalog.subagents).toMatchObject({
      status: "available",
      catalog: { subagents: [{ id: "reviewer", name: "reviewer" }] },
    });
  });

  test.each([
    ["disabled_by_env", { status: "blocked", reason: { code: "disabled_by_env" } }],
    ["sdk_opt_in_required", { status: "available" }],
    ["preference", { status: "available" }],
    [undefined, { status: "available" }],
  ] as const)(
    "reads speed availability %p from catalog initialization",
    async (reason, availability) => {
      const sdkQuery = createClaudeQueryFixture({
        supportedAgents: async () => [],
        supportedCommands: async () => [],
        supportedModels: async () => [modelFixture],
      });
      const initialization = {
        ...(await sdkQuery.initializationResult()),
        fast_mode_state: "off" as const,
      };
      if (reason) initialization.fast_mode_disabled_reason = reason;
      sdkQuery.initializationResult = async () => initialization;

      const catalog = await loadClaudeRuntimeCatalog(
        catalogInput,
        undefined,
        process.execPath,
        () => sdkQuery,
      );

      expect(catalog.models).toMatchObject({
        status: "available",
        catalog: { speedAvailability: availability },
      });
    },
  );

  test("keeps the other surfaces when one surface read fails", async () => {
    const failure = new Error("Claude agent list failed.");
    const sdkQuery = createClaudeQueryFixture({
      supportedAgents: mock(async () => {
        throw failure;
      }),
      supportedCommands: mock(async () => commandFixtures),
      supportedModels: mock(async () => [modelFixture]),
    });

    const catalog = await loadClaudeRuntimeCatalog(
      catalogInput,
      undefined,
      process.execPath,
      () => sdkQuery,
    );

    expect(catalog.subagents).toEqual({ status: "failed", cause: failure });
    expect(catalog.models?.status).toBe("available");
    expect(catalog.slashCommands?.status).toBe("available");
    expect(catalog.skills?.status).toBe("available");
  });

  test("reads every supported surface in one catalog session", async () => {
    const supportedAgents = mock(async () => agentFixtures);
    const supportedCommands = mock(async () => commandFixtures);
    const supportedModels = mock(async () => [modelFixture]);
    const sdkQuery = createClaudeQueryFixture({
      supportedAgents,
      supportedCommands,
      supportedModels,
    });

    const catalog = await loadClaudeRuntimeCatalog(
      catalogInput,
      undefined,
      process.execPath,
      () => sdkQuery,
    );

    expect(Object.keys(catalog).sort()).toEqual([
      "models",
      "runtime",
      "skills",
      "slashCommands",
      "subagents",
    ]);
    expect(supportedCommands).toHaveBeenCalledTimes(1);
    expect(supportedModels).toHaveBeenCalledTimes(1);
    expect(supportedAgents).toHaveBeenCalledTimes(1);
  });

  describe("with an MCP server that still connects", () => {
    const mcpPrompt: SlashCommand = {
      name: "docs:ask (MCP)",
      description: "Ask the docs",
      argumentHint: "",
    };
    const stream = async function* (messages: SDKMessage[]) {
      yield* messages;
    };
    const setup = (
      messages: SDKMessage[],
      status: "pending" | "connected" | "failed" = "pending",
    ) => {
      let commands = commandFixtures;
      const close = mock(() => {});
      const prompts: SDKUserMessage[] = [];
      const createQuery: ClaudeCatalogQueryFactory = ({ prompt, options }) => {
        const answers = stream(messages);
        return Object.assign(
          createClaudeQueryFixture({
            close,
            mcpServerStatus: async () => [{ name: "docs", status }],
            supportedAgents: async () => agentFixtures,
            supportedCommands: async () => commands,
            supportedModels: async () => [modelFixture],
          }),
          {
            next: async () => {
              if (prompts.length === 0) {
                const sent = await prompt[Symbol.asyncIterator]().next();
                if (!sent.done) prompts.push(sent.value);
                expect(options.persistSession).toBe(false);
                commands = [...commandFixtures, mcpPrompt];
              }
              return answers.next();
            },
          },
        );
      };
      return { close, createQuery, prompts };
    };
    const resultMessage = claudeSdkMessageFixture({
      type: "result",
      subtype: "success",
      uuid: "070fcb17-4482-4bd2-8652-7da83bba5e5c",
      session_id: "session-1",
      is_error: false,
      result: "",
    });

    test("gives the list without its prompts first and returns the complete list", async () => {
      const { close, createQuery, prompts } = setup([resultMessage]);
      const partial: AgentRuntimeCatalogRead[] = [];
      const complete = await loadClaudeRuntimeCatalog(
        { ...catalogInput, onPartialCatalog: (read) => partial.push(read) },
        undefined,
        process.execPath,
        createQuery,
      );

      const triggers = ({ slashCommands }: AgentRuntimeCatalogRead) =>
        slashCommands?.status === "available"
          ? slashCommands.catalog.commands.map(({ trigger }) => trigger)
          : [];
      expect(partial).toHaveLength(1);
      expect(triggers(partial[0]!)).not.toContain(mcpPrompt.name);
      expect(triggers(complete)).toEqual([...triggers(partial[0]!), mcpPrompt.name].toSorted());
      expect(complete.models).toEqual(partial[0]!.models!);
      expect(complete.subagents).toEqual(partial[0]!.subagents!);
      // The message that waits for the servers starts no model request.
      expect(prompts).toMatchObject([{ type: "user", shouldQuery: false }]);
      expect(close).toHaveBeenCalledTimes(1);
    });

    test("fails and closes the session when Claude ends before the servers started", async () => {
      const { close, createQuery } = setup([]);
      await expect(
        loadClaudeRuntimeCatalog(catalogInput, undefined, process.execPath, createQuery),
      ).rejects.toThrow("Claude ended before its MCP servers started.");
      expect(close).toHaveBeenCalledTimes(1);
    });

    test("a server that connected before the status read still gives its prompts", async () => {
      const { createQuery } = setup([resultMessage], "connected");
      const onPartialCatalog = mock(() => {});
      const { slashCommands } = await loadClaudeRuntimeCatalog(
        { ...catalogInput, onPartialCatalog },
        undefined,
        process.execPath,
        createQuery,
      );
      expect(JSON.stringify(slashCommands)).toContain(mcpPrompt.name);
      expect(onPartialCatalog).not.toHaveBeenCalled();
    });

    test("a server that failed needs no wait", async () => {
      const { createQuery, prompts } = setup([resultMessage], "failed");
      await loadClaudeRuntimeCatalog(catalogInput, undefined, process.execPath, createQuery);
      expect(prompts).toEqual([]);
    });

    test("without an answer to the wait, only the command and skill lists fail", async () => {
      jest.useFakeTimers();
      try {
        const { close, createQuery } = setup([]);
        const waiting = Promise.withResolvers<void>();
        const read = loadClaudeRuntimeCatalog(
          { ...catalogInput, onPartialCatalog: () => waiting.resolve() },
          undefined,
          process.execPath,
          (input) =>
            Object.assign(createQuery(input), {
              next: () => new Promise<IteratorResult<SDKMessage, void>>(() => {}),
            }),
        );
        await waiting.promise;
        await Promise.resolve();
        jest.advanceTimersByTime(8_000);
        const catalog = await read;
        expect(catalog.models?.status).toBe("available");
        expect(catalog.subagents?.status).toBe("available");
        for (const surface of [catalog.slashCommands, catalog.skills]) {
          const cause = surface?.status === "failed" ? surface.cause : null;
          expect(String(cause)).toContain("MCP prompts can be missing");
        }
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    test("a subagent read keeps its options and does not wait", async () => {
      const { createQuery, prompts } = setup([resultMessage]);
      let env: Options["env"];
      await loadClaudeRuntimeCatalog(
        { ...catalogInput, forSubagent: true },
        undefined,
        process.execPath,
        (input) => {
          env = input.options.env;
          expect(input.options).not.toHaveProperty("persistSession");
          return createQuery(input);
        },
      );
      expect(env).toMatchObject({
        MCP_CONNECTION_NONBLOCKING: "0",
        MCP_CONNECT_TIMEOUT_MS: "5000",
      });
      expect(prompts).toEqual([]);
    });
  });
  test("a models-only read does not wait for MCP servers and returns the same models", async () => {
    const received: Options[] = [];
    const supportedAgents = mock(async () => agentFixtures);
    const supportedCommands = mock(async () => commandFixtures);
    const read = (modelsOnly?: true) =>
      loadClaudeRuntimeCatalog(
        { ...catalogInput, modelsOnly },
        { PATH: "/bin" },
        process.execPath,
        ({ options }) => {
          received.push(options);
          return createClaudeQueryFixture({
            supportedAgents,
            supportedCommands,
            supportedModels: async () => [modelFixture],
          });
        },
        { profileArguments: ["--debug"] },
      );
    const full = await read();
    supportedAgents.mockClear();
    supportedCommands.mockClear();

    expect(await read(true)).toEqual({ runtime: full.runtime!, models: full.models! });
    expect(supportedAgents).not.toHaveBeenCalled();
    expect(supportedCommands).not.toHaveBeenCalled();

    // Only the wait differs. Claude Code exits on `strictMcpConfig` under a managed MCP file.
    const [fullOptions, modelOptions] = received.map(
      ({ abortController, env, spawnClaudeCodeProcess, persistSession: _persist, ...options }) => {
        const {
          MCP_CONNECTION_NONBLOCKING,
          MCP_CONNECT_TIMEOUT_MS,
          CLAUDE_CODE_MCP_STARTUP_WAIT_MS: _wait,
          ...sharedEnv
        } = env ?? {};
        return {
          wait: [MCP_CONNECTION_NONBLOCKING, MCP_CONNECT_TIMEOUT_MS],
          shared: {
            ...options,
            env: sharedEnv,
            canAbort: abortController !== undefined,
            hasSpawner: spawnClaudeCodeProcess !== undefined,
          },
        };
      },
    );
    expect(fullOptions?.wait).toEqual(["1", "1"]);
    expect(modelOptions?.wait).toEqual([undefined, "1"]);
    expect(modelOptions?.shared).toEqual(fullOptions!.shared);
    expect(modelOptions?.shared).toMatchObject({ skills: "all", hasSpawner: true });
    expect(modelOptions?.shared).not.toHaveProperty("strictMcpConfig");
  });

  test("a models-only read for a subagent keeps the delegated restrictions", async () => {
    let receivedOptions: Options | undefined;
    await loadClaudeRuntimeCatalog(
      { ...catalogInput, modelsOnly: true, forSubagent: true },
      undefined,
      process.execPath,
      ({ options }) => {
        receivedOptions = options;
        return createClaudeQueryFixture({ supportedModels: async () => [modelFixture] });
      },
    );
    expect(receivedOptions).toMatchObject({ strictMcpConfig: true, skills: [] });
  });

  test.each([undefined, true] as const)(
    "reports a failed model read as a failed surface and closes the session (models only: %p)",
    async (modelsOnly) => {
      const failure = new Error("Claude model list failed.");
      const close = mock(() => {});
      const catalog = await loadClaudeRuntimeCatalog(
        { ...catalogInput, modelsOnly },
        undefined,
        process.execPath,
        () =>
          createClaudeQueryFixture({
            close,
            supportedAgents: async () => [],
            supportedCommands: async () => [],
            supportedModels: async () => {
              throw failure;
            },
          }),
      );
      expect(catalog.models).toEqual({ status: "failed", cause: failure });
      expect(close).toHaveBeenCalledTimes(1);
    },
  );

  test("fails the whole read and closes the session when initialization fails", async () => {
    const failure = new Error("Claude catalog initialization failed.");
    const close = mock(() => {});
    const sdkQuery = createClaudeQueryFixture({
      close,
      initializationResult: mock(async () => {
        throw failure;
      }),
    });

    await expect(
      loadClaudeRuntimeCatalog(catalogInput, undefined, process.execPath, () => sdkQuery),
    ).rejects.toBe(failure);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("loadClaudeModelCatalog", () => {
  const model: ModelInfo = {
    value: "claude-sonnet-4-6",
    resolvedModel: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    description: "Claude Sonnet",
  };
  const readCatalog = (models: ModelInfo[]) =>
    loadClaudeModelCatalog("/repo", undefined, process.execPath, () =>
      createClaudeQueryFixture({ supportedModels: mock(async () => models) }),
    );

  test("reads only models and closes its short-lived session", async () => {
    const close = mock(() => {});
    const supportedModels = mock(async () => [model]);
    const supportedAgents = mock(async () => []);
    const supportedCommands = mock(async () => []);
    const sdkQuery = createClaudeQueryFixture({
      close,
      supportedModels,
      supportedAgents,
      supportedCommands,
    });

    const catalog = await loadClaudeModelCatalog(
      "/repo",
      undefined,
      process.execPath,
      () => sdkQuery,
    );

    expect(catalog.models).toMatchObject([{ id: "claude-sonnet-4-6" }]);
    expect(supportedModels).toHaveBeenCalledTimes(1);
    expect(supportedAgents).not.toHaveBeenCalled();
    expect(supportedCommands).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("lists one entry for each model that Claude reports, with its aliases", async () => {
    const catalog = await readCatalog([
      {
        value: "default",
        resolvedModel: "claude-haiku-5-5",
        displayName: "Default",
        description: "",
      },
      { value: "opus", resolvedModel: "claude-opus-5-5", displayName: "Opus 5.5", description: "" },
      {
        value: "haiku",
        resolvedModel: "claude-haiku-5-5",
        displayName: "Haiku 5.5",
        description: "",
      },
      {
        value: "claude-opus-4-8",
        resolvedModel: "claude-opus-4-8",
        displayName: "Opus 4.8",
        description: "",
      },
    ]);

    expect(
      catalog.models.map(({ modelId, modelName, aliases }) => ({ modelId, modelName, aliases })),
    ).toEqual([
      { modelId: "claude-haiku-5-5", modelName: "Haiku 5.5", aliases: ["default", "haiku"] },
      { modelId: "claude-opus-5-5", modelName: "Opus 5.5", aliases: ["opus"] },
      { modelId: "claude-opus-4-8", modelName: "Opus 4.8", aliases: undefined },
    ]);
    expect(catalog.defaultModelsByProvider).toEqual({ claude: "claude-haiku-5-5" });
  });

  test("fails when Claude does not report the model ID of a row", async () => {
    await expect(
      readCatalog([{ value: "opus", displayName: "Opus 5.5", description: "" }]),
    ).rejects.toThrow(
      "Claude did not report the model ID of 'opus'. Update Claude Code, then refresh the model catalog.",
    );
  });

  test("closes the session when the model read fails", async () => {
    const failure = new Error("Claude model read failed.");
    const close = mock(() => {});
    const sdkQuery = createClaudeQueryFixture({
      close,
      supportedModels: mock(async () => {
        throw failure;
      }),
    });

    await expect(
      loadClaudeModelCatalog("/repo", undefined, process.execPath, () => sdkQuery),
    ).rejects.toBe(failure);
    expect(close).toHaveBeenCalledTimes(1);
  });

  test("closes the session when initialization fails", async () => {
    const failure = new Error("Claude catalog initialization failed.");
    const close = mock(() => {});
    const sdkQuery = createClaudeQueryFixture({
      close,
      initializationResult: mock(async () => {
        throw failure;
      }),
    });

    await expect(
      loadClaudeModelCatalog("/repo", undefined, process.execPath, () => sdkQuery),
    ).rejects.toBe(failure);
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe("toClaudeHistoryMessages", () => {
  test("skips empty user and assistant transcript envelopes", () => {
    const history = toClaudeHistoryMessages(
      claudeSessionMessageFixtures([
        {
          type: "user",
          uuid: "user-empty",
          parent_tool_use_id: null,
          message: { role: "user", content: [] },
        },
        {
          type: "assistant",
          uuid: "assistant-empty",
          parent_tool_use_id: null,
          message: { role: "assistant", content: [] },
        },
      ]),
      () => "2026-06-25T20:00:00.000Z",
    );

    expect(history).toEqual([]);
  });

  test("hydrates Claude tool-use and tool-result entries as tool parts instead of blank messages", () => {
    const history = toClaudeHistoryMessages(
      claudeSessionMessageFixtures([
        {
          type: "assistant",
          uuid: "assistant-tool",
          parent_tool_use_id: null,
          message: {
            role: "assistant",
            content: [
              {
                type: "tool_use",
                id: "tool-1",
                name: "mcp__openducktor__odt_read_task",
                input: { taskId: "fairnest-io69" },
              },
            ],
          },
        },
        {
          type: "user",
          uuid: "user-tool-result",
          parent_tool_use_id: "tool-1",
          tool_use_result: {
            type: "tool_result",
            tool_use_id: "tool-1",
            content: [{ type: "text", text: "task loaded" }],
          },
          message: { role: "user", content: [] },
        },
      ]),
      () => "2026-06-25T20:00:00.000Z",
    );

    expect(history).toEqual([
      expect.objectContaining({
        messageId: "assistant-tool",
        role: "assistant",
        text: "",
        parts: [
          expect.objectContaining({
            kind: "tool",
            callId: "tool-1",
            output: "task loaded",
            status: "completed",
            tool: "mcp__openducktor__odt_read_task",
            toolType: "workflow",
          }),
        ],
      }),
    ]);
  });
});
