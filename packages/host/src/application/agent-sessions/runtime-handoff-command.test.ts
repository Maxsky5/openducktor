import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  RUNTIME_DESCRIPTORS_BY_KIND,
  HANDOFF_ATTEMPT_MISSING,
  agentChatHandoffResultSchema,
  subagentLaunchSchema,
  type SubagentBinding,
  type AgentChatHandoffSendInput,
  type AgentMessageTarget,
  type AgentSessionLiveEnvelope,
  type AgentSessionScope,
  type HandoffLink,
} from "@openducktor/contracts";
import type { LoadAgentRuntimeCatalogInput } from "@openducktor/core";
import { Effect } from "effect";
import {
  createTaskSessionLifecycleCoordinator,
  createWorktreeGates,
} from "../tasks/worktrees/task-session-lifecycle-coordinator";
import { HostValidationError } from "../../effect/host-errors";
import { createRuntimeHandoffCommands } from "./runtime-handoff-command";
import { createSessionOperationOwner } from "./session-operation-owner";
import {
  AgentSessionAcceptanceUnknownError,
  AgentSessionMessageAcceptedError,
} from "../../ports/agent-session-send-error";
import { nativeHandoffAdmission } from "../../composition/node/server/native-handoff-admission";
import type { AgentSessionOperationPolicy } from "./agent-session-operation-policy";
import { SessionOperationError } from "../../ports/session-operation-error";
import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { runnerFailure } from "../runners/runner-failure";
import { serviceOnTestRunner } from "../../test-support/test-runner";

const timestamp = "2026-01-01T00:00:00.000Z";
const source = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "scope",
  workingDirectory: "/repo",
  runtimeKind: "codex",
  externalSessionId: "source",
} as const;
const target = { ...source, runtimeKind: "opencode", externalSessionId: "target" } as const;
const { runnerId: _runnerId, workspaceId: _workspaceId, ...expectedActive } = source;
const input: AgentChatHandoffSendInput = {
  chat: { kind: "workspace_session", workspaceId: "scope", sessionId: "chat" },
  expectedActive,
  destination: { runtimeKind: "opencode", providerId: "provider", modelId: "model" },
  submissionId: "first-handoff",
  parts: [{ kind: "text", text: "Continue the review." }],
};

const setup = ({
  failFirstCommit = false,
  failRelease = false,
  disconnectAfterSend = false,
  unrecognizedReceipt = false,
  acceptedThenFailed = false,
  destinationWindow = 64_000,
  savedLinks = [],
  activeOverride,
  delegation,
  targetOverride = target,
  prepareSend = Effect.succeed("Review only."),
  scope = { kind: "repository", workspaceId: "scope" },
  withRootLock = (_target, work) => work,
}: {
  failFirstCommit?: boolean;
  failRelease?: boolean;
  disconnectAfterSend?: boolean;
  unrecognizedReceipt?: boolean;
  acceptedThenFailed?: boolean;
  /** null: the runtime does not report the window. */
  destinationWindow?: number | null;
  savedLinks?: HandoffLink[];
  activeOverride?: HandoffLink["to"];
  delegation?: { saved: SubagentBinding; activated: SubagentBinding };
  targetOverride?:
    | typeof target
    | {
        readonly runnerId: string;
        readonly workspaceId: string;
        readonly workingDirectory: string;
        readonly runtimeKind: "codex" | "opencode";
        readonly runtimeProfileId?: string;
        readonly externalSessionId: string;
      };
  prepareSend?: import("./runtime-handoff-command").RuntimeHandoffOwner["prepareSend"];
  scope?: AgentSessionScope;
  withRootLock?: ReturnType<typeof createSessionOperationOwner>["withRootLock"];
} = {}) => {
  const events: AgentSessionLiveEnvelope[] = [];
  const sent: Parameters<
    Parameters<typeof createRuntimeHandoffCommands>[0]["runtime"]["sendUserMessage"]
  >[0][] = [];
  const committed: Parameters<Parameters<typeof createRuntimeHandoffCommands>[0]["commit"]>[0][] =
    [];
  const live = {
    ref: source,
    title: "Review",
    activity: "idle" as const,
    startedAt: timestamp,
    pendingApprovals: [],
    pendingQuestions: [],
    contextUsage: null,
  };
  let commitAttempts = 0;
  const released: string[] = [];
  const catalogReads: LoadAgentRuntimeCatalogInput[] = [];
  const started: Parameters<
    Parameters<typeof createRuntimeHandoffCommands>[0]["creation"]["startSession"]
  >[0][] = [];
  const unexpected = (): never => {
    throw new Error("Unexpected side chat operation");
  };
  const commands = serviceOnTestRunner(
    createRuntimeHandoffCommands({
      ...(delegation && {
        sideChats: {
          start: unexpected,
          list: unexpected,
          discard: unexpected,
          updateTitle: unexpected,
          pendingPrefix: unexpected,
          name: unexpected,
          prepareAcceptance: unexpected,
          reconcileStarts: unexpected,
          confirmQueued: unexpected,
          send: unexpected,
          inheritance: (child) =>
            Effect.succeed({
              row: {
                workspaceId: child.workspaceId,
                id: "review",
                child,
                parent: {
                  kind: "workspace_session",
                  workspaceId: child.workspaceId,
                  sessionId: "parent",
                },
                firstMessageId: "original",
                delegation: {
                  firstRunId: "first",
                  clientRequestId: "request",
                  requestFingerprint: "hash",
                  binding: delegation.saved,
                },
              },
              inherited: undefined,
              copied: undefined,
            }),
        },
      }),
      worktreeReads: createTaskSessionLifecycleCoordinator(createWorktreeGates()),
      runtime: {
        read: () => Effect.succeed({ type: "live", session: live }),
        list: () => Effect.succeed([live]),
        sendUserMessage: (request) =>
          Effect.gen(function* () {
            sent.push(request);
            const accepted = {
              type: "user_message",
              externalSessionId: targetOverride.externalSessionId,
              timestamp,
              messageId: unrecognizedReceipt
                ? "other-message"
                : (request.handoff?.admissionId ?? "unmatched"),
              message: "Continue the review.",
              parts: [{ kind: "text", text: "Continue the review." }],
              state: "read",
            } as const;
            const message = { ...accepted, parts: [...accepted.parts] };
            return acceptedThenFailed
              ? yield* new AgentSessionMessageAcceptedError(
                  { sessionRef: targetOverride, acceptedMessage: message, stage: "live_update" },
                  new Error("Destination projection failed"),
                )
              : message;
          }),
        releaseSession: (ref) =>
          failRelease
            ? Effect.fail(new HostValidationError({ message: "Test release failure" }))
            : Effect.sync(() => {
                released.push(ref.externalSessionId);
              }),
        publishOperation: (event) =>
          disconnectAfterSend && sent.length
            ? Effect.fail(runnerFailure(source.runnerId, "runner_offline"))
            : Effect.sync(() => {
                events.push(event);
              }),
        retainOperation: () =>
          disconnectAfterSend
            ? Effect.fail(runnerFailure(source.runnerId, "runner_offline"))
            : Effect.void,
      },
      queries: {
        loadRuntimeCatalog: (input) => {
          catalogReads.push(input);
          return Effect.succeed({
            runtime: RUNTIME_DESCRIPTORS_BY_KIND.opencode,
            models: {
              status: "available",
              catalog: {
                defaultModelsByProvider: {},
                models: [
                  {
                    id: "model",
                    providerId: "provider",
                    providerName: "Provider",
                    modelId: "model",
                    modelName: "Model",
                    variants: ["balanced"],
                    contextWindow: 64_000,
                  },
                ],
              },
            },
          });
        },
      },
      readHistory: () =>
        Effect.succeed([
          {
            role: "user",
            state: "read",
            messageId: "original",
            timestamp,
            text: "Review src/app.ts.",
            displayParts: [],
            parts: [],
          },
          {
            role: "assistant",
            messageId: "first-response",
            timestamp,
            text: "I found the affected test.",
            parts: [
              {
                kind: "reasoning",
                messageId: "first-response",
                partId: "thinking",
                text: "private reasoning",
                completed: true,
              },
            ],
          },
          {
            role: "system",
            messageId: "runtime-error",
            timestamp,
            text: "The workspace could not be opened.",
            parts: [],
            notice: { tone: "error", reason: "session_error", title: "Error" },
          },
        ]),
      creation: {
        startSession: (request) =>
          Effect.sync(() => {
            started.push(request);
            return {
              ...targetOverride,
              ...(delegation && { delegation: delegation.activated }),
              startedAt: timestamp,
              title: "Review",
              status: "idle",
              sessionAssociation: scope,
            };
          }),
      },
      resolveOwner: () =>
        Effect.succeed({
          scope,
          prepareSend,
          requireWritable: Effect.void,
          active: activeOverride ?? savedLinks.at(-1)?.to ?? expectedActive,
          links: savedLinks,
        }),
      withRootLock,
      requireDestinationAdmission: () => Effect.void,
      policyFor: () => ({ run: (_ref, _operation, effect) => effect }),
      resolveParts: Effect.succeed,
      ensureNoScheduledWork: () => Effect.void,
      checkActiveMember: () => Effect.void,
      readDestinationBudget: () =>
        Effect.succeed({ contextWindow: destinationWindow ?? undefined, usedTokens: 0 }),
      readStagedHistory: () => {
        const messageId = sent[0]?.handoff?.admissionId;
        return Effect.succeed(
          unrecognizedReceipt && messageId
            ? [
                {
                  role: "user",
                  state: "read",
                  messageId,
                  timestamp,
                  text: "Continue the review.",
                  displayParts: [],
                  parts: [],
                },
              ]
            : [],
        );
      },
      readPrefix: () => Effect.succeed(null),
      commit: (value) =>
        Effect.suspend(() => {
          if (++commitAttempts === 1 && failFirstCommit) {
            return Effect.fail(new HostValidationError({ message: "Test write failure" }));
          }
          return Effect.sync(() => {
            committed.push(value);
          });
        }),
      publishOwner: () => Effect.void,
      digestPrefix: (bytes) => createHash("sha256").update(bytes).digest("hex"),
      admission: nativeHandoffAdmission,
    }),
  );
  return { commands, sent, committed, started, events, released, catalogReads };
};

test("sends the same history to a model with an unknown context window", async () => {
  const known = setup();
  const unknown = setup({ destinationWindow: null });
  try {
    await Effect.runPromise(known.commands.send(input));
    await Effect.runPromise(unknown.commands.send(input));
    const [sent] = unknown.sent;
    expect(sent?.handoff?.historyPrefix).toContain('User: "Review src/app.ts."');
    expect(sent?.handoff?.historyPrefix).toBe(known.sent[0]?.handoff?.historyPrefix ?? null);
  } finally {
    await Effect.runPromise(known.commands.shutdown());
    await Effect.runPromise(unknown.commands.shutdown());
  }
});

test("sends an attributed history and original draft exactly once to the selected runtime", async () => {
  const { commands, sent, committed, started, released, catalogReads } = setup();
  try {
    const result = await Effect.runPromise(commands.send(input));
    expect(result.handoff.committed).toBe(true);
    expect(result.failure).toBeUndefined();
    expect(catalogReads).toMatchObject([{ runtimeKind: "opencode", modelsOnly: true }]);
    // The commit makes the source a previous runtime, so its agent process ends.
    expect(released).toEqual([source.externalSessionId]);
    expect(await Effect.runPromise(commands.send(input))).toEqual(result);
    expect(sent).toHaveLength(1);
    expect(started[0]?.model).toEqual({
      ...input.destination,
      runtimeProfileId: "opencode",
      variant: "balanced",
    });
    expect(committed[0]?.model).toEqual({
      ...input.destination,
      runtimeProfileId: "opencode",
      variant: "balanced",
    });
    expect(sent[0]).toMatchObject({ ...target, parts: input.parts, systemPrompt: "Review only." });
    expect(sent[0]?.handoff?.historyPrefix).toContain('User: "Review src/app.ts."');
    expect(sent[0]?.handoff?.historyPrefix).toContain('Assistant: "I found the affected test."');
    expect(sent[0]?.handoff?.historyPrefix).toContain(
      'Activity: "The workspace could not be opened."',
    );
    expect(sent[0]?.handoff?.historyPrefix).not.toContain("private reasoning");
    expect(committed[0]?.link.firstMessageId).toBe(sent[0]?.handoff?.admissionId);
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});

test("commits an accepted handoff once when the runner disconnects before publication", async () => {
  const { commands, committed, sent } = setup({ disconnectAfterSend: true });
  try {
    const result = await Effect.runPromise(commands.send(input));
    expect(result).toMatchObject({
      pending: false,
      nativeOutcome: "accepted",
      handoff: { committed: true },
      failure: { stage: "publish" },
    });
    expect(await Effect.runPromise(commands.check(input))).toEqual(result);
    expect(committed).toHaveLength(1);
    expect(sent).toHaveLength(1);
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});

test("keeps a committed handoff and reports a failed release of the source", async () => {
  const { commands, committed } = setup({ failRelease: true });
  try {
    const result = await Effect.runPromise(commands.send(input));
    expect(result.handoff.committed).toBe(true);
    expect(committed).toHaveLength(1);
    expect(result.failure).toMatchObject({
      stage: "release",
      message: "Test release failure",
      nextAction: expect.stringContaining("Restart OpenDucktor"),
    });
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});

test("Check repairs a failed ownership save without hiding a failure after native acceptance", async () => {
  let admitted = true;
  const scope = { kind: "workflow", workspaceId: "scope", taskId: "task-1", role: "qa" } as const;
  const taskInput = {
    ...input,
    chat: {
      kind: "task_session",
      workspaceId: scope.workspaceId,
      taskId: scope.taskId,
      role: scope.role,
      first: expectedActive,
    },
  } satisfies AgentChatHandoffSendInput;
  const { commands, sent, committed, events, released } = setup({
    scope,
    failFirstCommit: true,
    acceptedThenFailed: true,
    prepareSend: Effect.suspend(() =>
      admitted
        ? Effect.succeed("Review only.")
        : Effect.fail(
            new HostValidationError({ message: "This task can no longer start a QA turn." }),
          ),
    ),
  });
  try {
    const result = await Effect.runPromise(commands.send(taskInput));
    expect(result.nativeOutcome).toBe("accepted");
    expect(result.handoff.committed).toBeUndefined();
    expect(result.failure?.stage).toBe("save");
    // The source stays live until the handoff is saved.
    expect(released).toEqual([]);
    expect(result.failure?.message).toContain("Destination projection failed");
    expect(commands.hasUnresolvedWorkspaceHandoff(scope.workspaceId)).toBe(true);
    expect(commands.hasUnresolvedWorkspaceHandoff("another")).toBe(false);
    expect(commands.hasUnresolvedTaskHandoff(scope)).toBe(true);
    expect(commands.hasUnresolvedTaskHandoff({ ...scope, workspaceId: "another" })).toBe(false);
    expect(commands.hasUnresolvedTaskHandoff({ ...scope, taskId: "another" })).toBe(false);
    expect(commands.acceptedDestination(target, scope)).toMatchObject({
      firstMessageId: result.handoff.acceptedLink?.firstMessageId,
      receipt: { version: 1 },
    });
    expect(commands.acceptedDestination(target, { ...scope, workspaceId: "another" })).toBeNull();
    expect(events).toContainEqual({
      type: "session_operation_updated",
      observation: expect.objectContaining({
        nativeOutcome: "accepted",
        pending: false,
        handoff: expect.objectContaining({ acceptedLink: result.handoff.acceptedLink }),
      }),
    });
    const blocked = await Effect.runPromise(
      Effect.result(
        commands.guardWork({
          ...source,
          sessionScope: scope,
        }),
      ),
    );
    expect(blocked._tag).toBe("Failure");
    admitted = false;
    const repaired = await Effect.runPromise(commands.check(taskInput));
    expect(repaired.handoff.committed).toBe(true);
    expect(released).toEqual([source.externalSessionId]);
    expect(commands.hasUnresolvedTaskHandoff(scope)).toBe(false);
    expect(commands.hasUnresolvedWorkspaceHandoff(scope.workspaceId)).toBe(false);
    expect(repaired.failure).toMatchObject({
      stage: "live_update",
      code: "agent_session_message_accepted",
      message: expect.stringContaining("Destination projection failed"),
    });
    expect(events).toContainEqual({
      type: "session_operation_updated",
      observation: expect.objectContaining({ failure: repaired.failure }),
    });
    expect(sent).toHaveLength(1);
    expect(committed).toHaveLength(1);
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});

test("a replacement host checks the committed message ID without resending", async () => {
  const first = setup();
  let link: HandoffLink | undefined;
  try {
    link = (await Effect.runPromise(first.commands.send(input))).handoff.acceptedLink;
  } finally {
    await Effect.runPromise(first.commands.shutdown());
  }
  if (!link) throw new Error("Expected the saved handoff link");
  const replacement = setup({
    savedLinks: [link],
    prepareSend: Effect.fail(new HostValidationError({ message: "The QA role is unavailable." })),
  });
  try {
    const proof = { chat: input.chat, submissionId: input.submissionId };
    const checked = agentChatHandoffResultSchema.parse(
      await Effect.runPromise(replacement.commands.check(proof)),
    );
    expect(checked.handoff).toMatchObject({ committed: true, acceptedLink: link });
    expect(checked.handoff.destination).toBeUndefined();
    const withHint = await Effect.runPromise(
      replacement.commands.check({
        ...proof,
        destination: { runtimeKind: "claude", providerId: "anthropic", modelId: "different" },
      }),
    );
    expect(withHint).toEqual(checked);
    const unrelated = await Effect.runPromise(
      Effect.result(replacement.commands.check({ ...input, submissionId: "another-attempt" })),
    );
    expect(unrelated._tag).toBe("Failure");
    expect(replacement.sent).toHaveLength(0);
  } finally {
    await Effect.runPromise(replacement.commands.shutdown());
  }
});

test("Check keeps delivery unconfirmed while Send waits for the source lock", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const { commands, sent } = setup({
    withRootLock: (_source, work) =>
      Effect.promise(() => {
        entered.resolve();
        return release.promise;
      }).pipe(Effect.andThen(work)),
  });
  const sending = Effect.runPromise(commands.send(input));
  try {
    await entered.promise;
    const unknown = await Effect.runPromise(Effect.flip(commands.check(input)));
    expect(unknown).toBeInstanceOf(SessionOperationError);
    expect(unknown).toMatchObject({
      observation: {
        submissionId: input.submissionId,
        nativeOutcome: "uncertain",
        failure: { code: HANDOFF_ATTEMPT_MISSING },
      },
    });
  } finally {
    release.resolve();
    try {
      expect((await sending).handoff.committed).toBe(true);
      expect(sent).toHaveLength(1);
    } finally {
      await Effect.runPromise(commands.shutdown());
    }
  }
});

test("does not start a destination while the source has uncertain native delivery", async () => {
  const root: AgentMessageTarget = {
    ...source,
    sessionScope: { kind: "repository", workspaceId: input.chat.workspaceId },
  };
  const unexpected = () => Effect.die("Unexpected command preparation");
  const policy: AgentSessionOperationPolicy = {
    run: (_target, _operation, work) => work,
    runSend: (_target, work) => work,
    validateRef: unexpected,
    prepareForkSource: unexpected,
    prepareDelivery: unexpected,
    prepareSend: unexpected,
    prepareResume: unexpected,
    prepareModelUpdate: unexpected,
    recordAcceptedMessage: unexpected,
    recordAcceptedGoal: unexpected,
  };
  const owner = createSessionOperationOwner({
    resolveRoot: () => Effect.succeed(root),
    policyFor: () => policy,
    publish: () => Effect.void,
    retain: () => Effect.void,
  });
  const { commands, started } = setup({ withRootLock: owner.withRootLock });
  try {
    await Effect.runPromise(
      Effect.result(
        owner.run(
          root,
          "submission",
          Effect.gen(function* () {
            const options = yield* owner.options();
            options.onSent();
            return yield* new AgentSessionAcceptanceUnknownError({
              message: "The source accepted the request connection but its reply was lost.",
              messageId: "source-message",
              cause: new Error("Lost reply"),
            });
          }),
          "source-submission",
        ),
      ),
    );
    const blocked = await Effect.runPromise(commands.send(input));
    expect(blocked.nativeOutcome).toBe("not_issued");
    expect(blocked.failure?.message).toContain("earlier operation with uncertain acceptance");
    expect(started).toHaveLength(0);
    owner.forgetRunner(root.runnerId);
    await Effect.runPromise(owner.requireStopSettled(root));
  } finally {
    await Effect.runPromise(commands.shutdown());
    await Effect.runPromise(owner.shutdown());
  }
});

test("a removed runner releases its unconfirmed handoff and operation", async () => {
  const { commands } = setup({ failFirstCommit: true });
  try {
    await Effect.runPromise(commands.send(input));
    commands.forgetRunner(crypto.randomUUID());
    expect(commands.hasUnresolvedWorkspaceHandoff(source.workspaceId)).toBe(true);
    commands.forgetRunner(source.runnerId);
    expect(commands.hasUnresolvedWorkspaceHandoff(source.workspaceId)).toBe(false);
    expect(commands.stagedOwners()).toEqual([]);
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});

test("keeps an unrecognized receipt uncertain until native history confirms the same submission", async () => {
  const { commands, sent, committed } = setup({ unrecognizedReceipt: true });
  try {
    const result = await Effect.runPromise(commands.send(input));
    expect(result.nativeOutcome).toBe("uncertain");
    expect(committed).toHaveLength(0);
    const checked = await Effect.runPromise(commands.check(input));
    expect(checked.handoff.committed).toBe(true);
    expect(committed[0]?.link.firstMessageId).toBe(sent[0]?.handoff?.admissionId);
    expect(sent).toHaveLength(1);
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});

test.each([undefined, "team"] as const)(
  "a delegated handoff verifies the saved source profile (%s) and commits only the new binding",
  async (runtimeProfileId) => {
    const saved: SubagentBinding = {
      rolePolicy: { tools: ["odt_read_task"], readOnly: false },
      native: [{ kind: "opencode", policy: [] }],
      mcpTools: ["odt_read_task"],
    };
    const activated = { ...saved, rolePolicy: { ...saved.rolePolicy, readOnly: true } };
    const { commands, started, committed, sent } = setup({
      activeOverride: { ...expectedActive, runtimeProfileId },
      delegation: { saved, activated },
    });
    try {
      const result = await Effect.runPromise(commands.send(input));
      expect(result.handoff.committed).toBe(true);
      expect(subagentLaunchSchema.parse(started[0]?.delegation)).toEqual({
        subagentId: "review",
        binding: saved,
        source: { ...source, runtimeProfileId },
      });
      expect(committed[0]?.subagent).toEqual({ subagentId: "review", binding: activated });
      expect(sent).toHaveLength(1);
    } finally {
      await Effect.runPromise(commands.shutdown());
    }
  },
);

test("preserves active source runtimeProfileId on same-harness cross-profile handoff", async () => {
  const sameHarnessTarget = {
    ...source,
    runtimeProfileId: "codex",
    externalSessionId: "target-default",
  } as const;
  const { commands, committed, started } = setup({
    activeOverride: { ...expectedActive, runtimeProfileId: "codex-work" },
    targetOverride: sameHarnessTarget,
  });
  try {
    const result = await Effect.runPromise(
      commands.send({
        ...input,
        destination: {
          runtimeKind: "codex",
          runtimeProfileId: "codex",
          providerId: "provider",
          modelId: "model",
        },
      }),
    );
    expect(result.handoff.committed).toBe(true);
    expect(started[0]?.runtimeProfileId).toBe("codex");
    expect(committed[0]?.link.from.runtimeProfileId).toBe("codex-work");
    expect(committed[0]?.link.to.runtimeProfileId).toBe("codex");
  } finally {
    await Effect.runPromise(commands.shutdown());
  }
});
