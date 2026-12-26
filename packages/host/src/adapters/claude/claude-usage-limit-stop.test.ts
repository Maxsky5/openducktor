import { TEST_RUNNER_ID } from "../../test-support/runner-id";
import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRuntimeQueryError } from "@openducktor/core";
import { Effect } from "effect";
import type { SessionStoreEntry } from "@anthropic-ai/claude-agent-sdk";
import { toClaudeHistoryMessages } from "./claude-agent-sdk-history";
import { claudeHistoryMessagesFixture } from "./claude-agent-sdk-test-messages";
import { retainParsedClaudeTranscriptRecord } from "./claude-transcript-retention";
import type { ClaudeTranscriptReader } from "./claude-transcript-reader";
import { readClaudeUsageLimitResetEpochMs } from "./claude-agent-sdk-history-assistant";
import {
  latestClaudeUsageLimitStop,
  createClaudeUsageLimitStopReader,
  USAGE_LIMIT_SCAN_TAIL_BYTES,
} from "./claude-usage-limit-stop";

const RESET_SECONDS = 1_792_935_600;
const user = (uuid: string, timestamp: string): SessionStoreEntry => ({
  type: "user",
  uuid,
  timestamp,
  session_id: "session-1",
  message: { role: "user", content: "Fix the build" },
});
type LimitFields = {
  apiError?: string;
  apiErrorParams?: {
    rate_limit_info: { resetsAt: number; status?: string; rateLimitType?: string };
  };
  quotaLimits?: { resetsAt: number | string; status?: string; upgradePaths?: string[] };
};
const limitError = (fields: LimitFields): SessionStoreEntry => ({
  type: "assistant",
  uuid: "00000000-0000-4000-8000-000000000002",
  timestamp: "2026-10-25T12:17:26.688Z",
  session_id: "session-1",
  error: "rate_limit",
  message: {
    id: "limit-response",
    model: "<synthetic>",
    role: "assistant",
    content: [{ type: "text", text: "You've hit your session limit" }],
    stop_reason: "stop_sequence",
  },
  ...fields,
});
// The fields of a saved Claude Code 2.1.309 usage-limit error.
const savedLimitFields: LimitFields = {
  apiError: "usage_limit_reached",
  apiErrorParams: {
    rate_limit_info: { status: "rejected", resetsAt: RESET_SECONDS, rateLimitType: "five_hour" },
  },
  quotaLimits: { status: "rejected", resetsAt: RESET_SECONDS, upgradePaths: ["overage"] },
};

describe("Claude usage-limit stops", () => {
  test("history keeps only the reset times of a usage-limit error", () => {
    const retained = retainParsedClaudeTranscriptRecord(
      JSON.parse(JSON.stringify(limitError(savedLimitFields))),
    );

    expect(retained?.quotaLimits).toEqual({ resetsAt: RESET_SECONDS });
    expect(retained?.apiErrorParams).toEqual({ rate_limit_info: { resetsAt: RESET_SECONDS } });
    expect(retained?.apiError).toBeUndefined();
  });

  test("reads the reset from quotaLimits, else from the API error parameters", () => {
    const resetOf = (fields: LimitFields) =>
      readClaudeUsageLimitResetEpochMs(claudeHistoryMessagesFixture([limitError(fields)])[0]!);

    expect(resetOf(savedLimitFields)).toBe(RESET_SECONDS * 1000);
    expect(resetOf({ apiErrorParams: { rate_limit_info: { resetsAt: RESET_SECONDS + 60 } } })).toBe(
      (RESET_SECONDS + 60) * 1000,
    );
    expect(resetOf({ quotaLimits: { resetsAt: "soon" } })).toBe(undefined);
    expect(resetOf({})).toBe(undefined);
  });

  test("a restored history notice keeps the reset time of the live error", () => {
    const history = toClaudeHistoryMessages(
      claudeHistoryMessagesFixture([
        user("00000000-0000-4000-8000-000000000001", "2026-10-25T12:00:00.000Z"),
        limitError(savedLimitFields),
      ]),
      () => "2026-10-25T12:17:26.688Z",
    );

    expect(history.at(-1)).toMatchObject({
      messageId: "limit-response",
      notice: { reason: "session_error", usageLimit: { resetsAtEpochMs: RESET_SECONDS * 1000 } },
    });
  });

  test("finds the stop of the latest turn with the ID of the live turn error", () => {
    const messages = claudeHistoryMessagesFixture([
      user("00000000-0000-4000-8000-000000000001", "2026-10-25T12:00:00.000Z"),
      limitError(savedLimitFields),
      { type: "result", subtype: "error_during_execution", uuid: "result-1" },
    ]);

    expect(latestClaudeUsageLimitStop(messages)).toEqual({
      stopId: "limit-response",
      occurredAtEpochMs: Date.parse("2026-10-25T12:17:26.688Z"),
      resetsAtEpochMs: RESET_SECONDS * 1000,
    });
    expect(latestClaudeUsageLimitStop(claudeHistoryMessagesFixture([limitError({})]))).toEqual({
      stopId: "limit-response",
      occurredAtEpochMs: Date.parse("2026-10-25T12:17:26.688Z"),
    });
  });

  test("a later prompt or reply ends the stop", () => {
    expect(
      latestClaudeUsageLimitStop(
        claudeHistoryMessagesFixture([
          limitError(savedLimitFields),
          user("00000000-0000-4000-8000-000000000003", "2026-10-25T18:00:00.000Z"),
        ]),
      ),
    ).toBeNull();
    expect(
      latestClaudeUsageLimitStop(
        claudeHistoryMessagesFixture([
          limitError(savedLimitFields),
          {
            type: "assistant",
            uuid: "00000000-0000-4000-8000-000000000004",
            session_id: "session-1",
            message: { id: "reply", role: "assistant", content: [{ type: "text", text: "Done" }] },
          },
        ]),
      ),
    ).toBeNull();
  });
});

const limitLine = { type: "assistant", error: "rate_limit" };

const withClaudeFolder = async (
  run: (fixture: {
    projects: string;
    /** The sessions whose full transcript the reader parsed. */
    parsed: string[];
    write: (folder: string, sessionId: string, lines: unknown[]) => Promise<void>;
    createReader: () => (externalSessionId: string) => Promise<string | null>;
  }) => Promise<void>,
): Promise<void> => {
  const root = await fs.mkdtemp(join(tmpdir(), "claude-usage-limit-"));
  const projects = join(root, "projects");
  const parsed: string[] = [];
  const reader: ClaudeTranscriptReader = {
    read: (input) => {
      parsed.push(input.externalSessionId);
      return Effect.fail(new AgentRuntimeQueryError("request_failed", "Read stopped by the test."));
    },
  };
  try {
    await run({
      projects,
      parsed,
      write: async (folder, sessionId, lines) => {
        await fs.mkdir(join(projects, folder), { recursive: true });
        await fs.writeFile(
          join(projects, folder, `${sessionId}.jsonl`),
          `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
        );
      },
      // A read gives its failure message, or null when the session has no stop.
      createReader: () => {
        const readStop = createClaudeUsageLimitStopReader(reader, { CLAUDE_CONFIG_DIR: root });
        return (externalSessionId) =>
          Effect.runPromise(
            readStop({
              runnerId: TEST_RUNNER_ID,
              workspaceId: "repo",
              runtimeKind: "claude",
              workingDirectory: root,
              externalSessionId,
            }).pipe(
              Effect.match({ onSuccess: () => null, onFailure: (failure) => failure.message }),
            ),
          );
      },
    });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
};

describe("Claude latest usage-limit stop read", () => {
  test("reads only a transcript that ends near a usage-limit error", async () => {
    await withClaudeFolder(async ({ parsed, write, createReader }) => {
      const longReply = {
        type: "assistant",
        message: { content: "x".repeat(USAGE_LIMIT_SCAN_TAIL_BYTES) },
      };
      await write("project", "old-limit", [limitLine, longReply]);
      await write("project", "recent-limit", [longReply, limitLine]);
      const read = createReader();

      expect(await read("old-limit")).toBeNull();
      expect(await read("recent-limit")).toContain("Read stopped by the test.");
      expect(parsed).toEqual(["recent-limit"]);
    });
  });

  test("the reads of one reader list each project folder once", async () => {
    await withClaudeFolder(async ({ projects, parsed, write, createReader }) => {
      const sessions = ["session-a", "session-b", "session-c", "session-d"];
      for (const session of sessions) await write(`project-${session}`, session, [limitLine]);
      const observe = spyOn(fs, "readdir");
      let listed: string[];
      try {
        const read = createReader();
        await Promise.all([...sessions, "missing"].map(read));
        listed = observe.mock.calls.map(([path]) => String(path));
      } finally {
        observe.mockRestore();
      }

      expect(listed.sort()).toEqual([
        projects,
        ...sessions.map((session) => join(projects, `project-${session}`)),
      ]);
      expect(parsed.sort()).toEqual(sessions);
    });
  });

  test("a new reader finds a transcript that Claude saved after the last listing", async () => {
    await withClaudeFolder(async ({ parsed, write, createReader }) => {
      await write("project", "session-a", [limitLine]);
      const first = createReader();
      await first("session-a");
      await write("project", "session-b", [limitLine]);

      expect(await first("session-b")).toBeNull();
      await createReader()("session-b");
      expect(parsed).toEqual(["session-a", "session-b"]);
    });
  });

  test("a duplicate transcript fails only its own session", async () => {
    await withClaudeFolder(async ({ parsed, write, createReader }) => {
      for (const folder of ["first", "second"]) await write(folder, "duplicate", [limitLine]);
      await write("second", "session-a", [limitLine]);
      const read = createReader();

      expect(await read("duplicate")).toContain(
        "Multiple Claude transcripts have this session ID.",
      );
      await read("session-a");
      expect(parsed).toEqual(["session-a"]);
    });
  });

  test("a Claude folder without projects has no stop", async () => {
    await withClaudeFolder(async ({ createReader }) => {
      expect(await createReader()("session-a")).toBeNull();
    });
  });

  test("does not follow a symbolic link in place of a project folder", async () => {
    await withClaudeFolder(async ({ projects, parsed, write, createReader }) => {
      await write("project", "session-a", [limitLine]);
      const target = join(projects, "..", "linked");
      await fs.mkdir(target);
      await fs.writeFile(join(target, "session-b.jsonl"), `${JSON.stringify(limitLine)}\n`);
      await fs.symlink(target, join(projects, "link"), "junction");
      const read = createReader();

      expect(await read("session-b")).toBeNull();
      await read("session-a");
      expect(parsed).toEqual(["session-a"]);
    });
  });

  test("a project folder that Claude removes during the listing hides no other session", async () => {
    await withClaudeFolder(async ({ parsed, write, createReader }) => {
      const sessions = ["session-a", "session-b", "session-c"];
      for (const session of sessions) await write(`project-${session}`, session, [limitLine]);
      // The first folder that the listing opens is gone.
      const observe = spyOn(fs, "lstat").mockRejectedValueOnce(
        Object.assign(new Error("No such file or directory"), { code: "ENOENT" }),
      );
      try {
        const read = createReader();
        const outcomes = await Promise.all(sessions.map(read));
        expect(outcomes.filter((outcome) => outcome === null)).toHaveLength(1);
      } finally {
        observe.mockRestore();
      }
      expect(parsed).toHaveLength(2);
    });
  });

  test("a failed listing fails each read with its cause", async () => {
    await withClaudeFolder(async ({ write, createReader }) => {
      await write("project", "session-a", [limitLine]);
      const observe = spyOn(fs, "readdir").mockRejectedValue(
        Object.assign(new Error("Permission denied"), { code: "EACCES" }),
      );
      try {
        const read = createReader();
        const failures = await Promise.all(["session-a", "session-b"].map(read));
        for (const failure of failures) expect(failure).toContain("Permission denied");
      } finally {
        observe.mockRestore();
      }
    });
  });
});
