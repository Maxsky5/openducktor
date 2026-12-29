import { describe, expect, test } from "bun:test";
import { parseCodexAppServerClientRequest } from "./codex-app-server-request-schemas";
import { parseCodexAppServerRequestResult } from "./codex-app-server-result-schemas";

describe("Codex app-server 0.149 experimental request schemas", () => {
  test.each([
    {},
    { detail: null },
    { detail: "auto" },
    { detail: "low" },
    { detail: "high" },
    { detail: "original" },
  ])("preserves image detail in user input: %j", (detail) => {
    const request = {
      method: "turn/start",
      params: {
        threadId: "thread-1",
        input: [
          { type: "image", url: "https://example.com/image.png", ...detail },
          { type: "localImage", path: "/tmp/image.png", ...detail },
        ],
      },
    };

    expect(parseCodexAppServerClientRequest(request)).toEqual(request);
  });

  test("rejects invalid image detail values", () => {
    for (const detail of ["", "invalid", 1, true]) {
      for (const input of [
        { type: "image", url: "https://example.com/image.png", detail },
        { type: "localImage", path: "/tmp/image.png", detail },
      ]) {
        expect(() =>
          parseCodexAppServerClientRequest({
            method: "turn/start",
            params: { threadId: "thread-1", input: [input] },
          }),
        ).toThrow();
      }
    }
  });

  const fullRequests = [
    {
      method: "initialize",
      params: {
        clientInfo: { name: "openducktor", title: "OpenDucktor", version: "0.149.0" },
        capabilities: {
          experimentalApi: true,
          requestAttestation: false,
          optOutNotificationMethods: ["thread/started"],
        },
      },
    },
    {
      method: "thread/start",
      params: {
        model: "gpt-5.3-codex",
        cwd: "/repo",
        approvalPolicy: "on-request",
        approvalsReviewer: "guardian_subagent",
        sandbox: "workspace-write",
        config: { model_reasoning_summary: "concise" },
        developerInstructions: "Developer instructions",
        ephemeral: false,
        historyMode: "paginated",
        environments: [
          {
            environmentId: "environment-1",
            cwd: "/repo",
            runtimeWorkspaceRoots: ["/repo"],
          },
        ],
      },
    },
    {
      method: "thread/resume",
      params: {
        threadId: "thread-1",
        model: "gpt-5.3-codex",
        cwd: "/repo",
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandbox: "workspace-write",
        config: { model_reasoning_summary: "concise" },
        developerInstructions: "Developer instructions",
        excludeTurns: true,
        initialTurnsPage: { limit: 25, sortDirection: "desc", itemsView: "full" },
      },
    },
    {
      method: "thread/fork",
      params: {
        threadId: "thread-1",
        lastTurnId: "turn-10",
        model: "gpt-5.3-codex",
        cwd: "/repo",
        approvalPolicy: "on-request",
        approvalsReviewer: "auto_review",
        sandbox: "workspace-write",
        config: { model_reasoning_summary: "concise" },
        developerInstructions: "Developer instructions",
        excludeTurns: true,
        deferGoalContinuation: true,
      },
    },
    {
      method: "thread/list",
      params: {
        cursor: "cursor-1",
        limit: 50,
        sortKey: "section_position",
        modelProviders: ["openai"],
        sourceKinds: ["appServer", "subAgentThreadSpawn"],
        archived: false,
        cwd: ["/repo", "/shared"],
        useStateDbOnly: true,
      },
    },
    {
      method: "skills/list",
      params: { cwds: ["/repo", "/shared"], forceReload: true },
    },
    {
      method: "mcpServerStatus/list",
      params: { cursor: null, limit: 50, detail: "toolsAndAuthOnly", threadId: "thread-1" },
    },
    {
      method: "mcpServer/oauth/login",
      params: { name: "docs", threadId: null, timeoutSecs: 300 },
    },
    {
      method: "turn/start",
      params: {
        threadId: "thread-1",
        clientUserMessageId: "message-1",
        input: [
          {
            type: "text",
            text: "Review @src/index.ts",
            text_elements: [{ byteRange: { start: 7, end: 20 }, placeholder: "source" }],
          },
          { type: "image", detail: "original", url: "https://example.com/image.png" },
          { type: "localImage", detail: "high", path: "/tmp/image.png" },
          { type: "audio", url: "https://example.com/audio.wav" },
          { type: "localAudio", path: "/tmp/audio.wav" },
          { type: "skill", name: "review", path: "/skills/review/SKILL.md" },
          { type: "mention", name: "index.ts", path: "/repo/src/index.ts" },
        ],
        additionalContext: {
          repository: { value: "OpenDucktor", kind: "application" },
          pasted: { value: "Untrusted text", kind: "untrusted" },
        },
        approvalPolicy: "on-request",
        approvalsReviewer: "user",
        sandboxPolicy: { type: "externalSandbox", networkAccess: "restricted" },
        model: "gpt-5.3-codex",
        serviceTier: "priority",
        effort: "future-adaptive",
        outputSchema: { type: "object", properties: { result: { type: "string" } } },
      },
    },
    {
      method: "turn/steer",
      params: {
        threadId: "thread-1",
        clientUserMessageId: "message-2",
        input: [{ type: "audio", url: "https://example.com/steer.wav" }],
        expectedTurnId: "turn-1",
      },
    },
  ];

  for (const request of fullRequests) {
    test(`preserves every field that OpenDucktor can send with ${request.method}`, () => {
      expect(parseCodexAppServerClientRequest(request)).toEqual(request);
    });
  }

  const removedOrInvalidFields = [
    { method: "thread/start", params: { effort: "high" } },
    { method: "thread/resume", params: { threadId: "thread-1", effort: "high" } },
    { method: "thread/fork", params: { threadId: "thread-1", effort: "high" } },
    { method: "thread/fork", params: { threadId: "thread-1", personality: "friendly" } },
    { method: "thread/fork", params: { threadId: "thread-1", beforeTurnId: "turn-1" } },
    { method: "skills/list", params: { cwd: "/repo" } },
    { method: "thread/resume", params: { threadId: "thread-1", excludeTurns: null } },
    { method: "thread/fork", params: { threadId: "thread-1", ephemeral: null } },
    { method: "skills/list", params: { forceReload: null } },
  ];

  for (const request of removedOrInvalidFields) {
    test(`rejects removed or invalid ${request.method} fields`, () => {
      expect(() => parseCodexAppServerClientRequest(request)).toThrow();
    });
  }

  test("parses the background terminal requests and their results", () => {
    const terminate = {
      method: "thread/backgroundTerminals/terminate",
      params: { threadId: "thread-1", processId: "1234" },
    };
    const clean = { method: "thread/backgroundTerminals/clean", params: { threadId: "thread-1" } };
    expect(parseCodexAppServerClientRequest(terminate)).toEqual(terminate);
    expect(parseCodexAppServerClientRequest(clean)).toEqual(clean);
    expect(() =>
      parseCodexAppServerClientRequest({
        method: "thread/backgroundTerminals/terminate",
        params: { threadId: "thread-1", processId: 1234 },
      }),
    ).toThrow();
    expect(
      parseCodexAppServerRequestResult("thread/backgroundTerminals/terminate", {
        terminated: false,
      }),
    ).toEqual({ terminated: false });
    expect(() =>
      parseCodexAppServerRequestResult("thread/backgroundTerminals/terminate", {}),
    ).toThrow();
    expect(parseCodexAppServerRequestResult("thread/backgroundTerminals/clean", {})).toEqual({});
  });

  test("parses an item read of one turn with 1 to 100 items", () => {
    const read = (itemIds: string[]) => ({
      method: "thread/items/read",
      params: { threadId: "thread-1", turnId: "turn-1", itemIds },
    });
    expect(parseCodexAppServerClientRequest(read(["item-1"]))).toEqual(read(["item-1"]));
    expect(() => parseCodexAppServerClientRequest(read([]))).toThrow();
    expect(() =>
      parseCodexAppServerClientRequest(read(Array.from({ length: 101 }, () => "item"))),
    ).toThrow();
    const item = { type: "imageView", id: "item-1", path: "/repo/image.png" };
    expect(
      parseCodexAppServerRequestResult("thread/items/read", {
        data: [{ turnId: "turn-1", item, startedAtMs: 1, completedAtMs: 2 }],
      }),
    ).toEqual({ data: [{ turnId: "turn-1", item }] });
    expect(() => parseCodexAppServerRequestResult("thread/items/read", {})).toThrow();
  });

  test("parses the thread sample request and reads only its text", () => {
    const sample = {
      method: "thread/sample",
      params: { threadId: "thread-1", expectedTurnId: "turn-1", prompt: "Next?", effort: "low" },
    };
    expect(parseCodexAppServerClientRequest(sample)).toEqual(sample);
    expect(
      parseCodexAppServerRequestResult("thread/sample", {
        sourceTurnId: "turn-1",
        responseId: "response-1",
        text: null,
        inputTokens: 10,
        cachedInputTokens: 8,
        outputTokens: 0,
      }),
    ).toEqual({ text: null });
    expect(() => parseCodexAppServerRequestResult("thread/sample", {})).toThrow();
  });

  test("rejects invalid u32 pagination limits", () => {
    for (const limit of [-1, 1.5, 4_294_967_296]) {
      const requests = [
        { method: "model/list", params: { limit } },
        { method: "thread/list", params: { limit } },
        { method: "thread/loaded/list", params: { limit } },
        { method: "thread/turns/list", params: { threadId: "thread-1", limit } },
        {
          method: "thread/resume",
          params: { threadId: "thread-1", initialTurnsPage: { limit } },
        },
      ];
      for (const request of requests) {
        expect(() => parseCodexAppServerClientRequest(request)).toThrow();
      }
    }
  });

  test("rejects invalid usize text byte ranges", () => {
    for (const start of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      expect(() =>
        parseCodexAppServerClientRequest({
          method: "turn/start",
          params: {
            threadId: "thread-1",
            input: [
              {
                type: "text",
                text: "Review @src/index.ts",
                text_elements: [{ byteRange: { start, end: 20 }, placeholder: "source" }],
              },
            ],
          },
        }),
      ).toThrow();
    }
  });

  test("parses model/list future reasoning efforts without later model metadata", () => {
    const response = {
      data: [
        {
          defaultReasoningEffort: "future-adaptive",
          description: "Codex 0.149 model",
          displayName: "GPT-5.3 Codex",
          hidden: false,
          id: "gpt-5.3-codex",
          inputModalities: ["text", "image"],
          isDefault: true,
          model: "gpt-5.3-codex",
          serviceTiers: [],
          supportedReasoningEfforts: [
            { reasoningEffort: "future-adaptive", description: "Future reasoning" },
          ],
        },
      ],
      nextCursor: null,
    };

    expect(parseCodexAppServerRequestResult("model/list", response)).toEqual(response);
  });

  test("rejects empty reasoning efforts", () => {
    expect(() =>
      parseCodexAppServerClientRequest({
        method: "turn/start",
        params: { threadId: "thread-1", input: [], effort: "" },
      }),
    ).toThrow();
  });
});
