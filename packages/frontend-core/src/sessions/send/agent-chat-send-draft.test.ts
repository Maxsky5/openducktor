import { createTestClientConnection } from "../../test-support/test-client-connection";
import { catalogModel } from "../../test-support/shared-test-fixtures";
import { TEST_RUNNER_ID } from "../../test-support/runner-fixture";
import { describe, expect, mock, test } from "bun:test";
import {
  formatModelMention,
  modelMentions,
  LOCAL_ATTACHMENT_BYTE_LIMIT,
  type ReusablePrompt,
} from "@openducktor/contracts";
import type { AgentModelCatalog } from "@openducktor/core";
import {
  type AgentChatComposerDraft,
  createComposerAttachment,
  createFileReferenceSegment,
  createModelMentionSegment,
  createSlashCommandSegment,
  createSessionMentionSegment,
  createTextSegment,
} from "../../drafts/agent-chat-composer-draft";
import { toReusablePromptSlashCommand } from "./agent-chat-reusable-prompts";
import {
  createAgentChatSendAttachmentStager,
  draftToShownParts,
  resolveAgentChatSendDraftParts,
  prepareSubmissionDraft,
  submissionScope,
} from "./agent-chat-send-draft";

const modelDescriptor: AgentModelCatalog["models"][number] = catalogModel(
  "openai",
  "OpenAI",
  "gpt-5",
  "GPT-5",
  {
    variants: ["default"],
    contextWindow: 200_000,
    outputLimit: 8_192,
    attachmentSupport: {
      image: false,
      audio: false,
      video: false,
      pdf: true,
    },
  },
);

const createPrompt = (): ReusablePrompt => ({
  id: "prompt-1",
  name: "review",
  description: "",
  content: "Review this",
});

const textDraft = (text: string): AgentChatComposerDraft => ({
  segments: [createTextSegment(text)],
  attachments: [],
});

type ResolvePartsInput = Parameters<typeof resolveAgentChatSendDraftParts>[0];

// A path-backed attachment needs no stager. This device has no file to stage.
const stageWithoutDeviceFiles = createAgentChatSendAttachmentStager(async (file) => {
  throw new Error(`The test device cannot stage '${file.name}'.`);
}, TEST_RUNNER_ID);

type DefaultedInput = "supportsAttachments" | "stageAttachment";

const resolveParts = async (
  input: Omit<ResolvePartsInput, DefaultedInput> & Partial<Pick<ResolvePartsInput, DefaultedInput>>,
) =>
  resolveAgentChatSendDraftParts({
    supportsAttachments: true,
    stageAttachment: stageWithoutDeviceFiles,
    ...input,
  });

describe("resolveAgentChatSendDraftParts", () => {
  test("sends a delegated command, model and file as literal text without reusable prompt expansion", async () => {
    const target = {
      runtimeKind: "claude",
      runtimeProfileId: "team",
      providerId: "anthropic",
      modelId: "opus",
    } as const;
    const draft = {
      segments: [
        createSlashCommandSegment(toReusablePromptSlashCommand(createPrompt())),
        createTextSegment(" "),
        createModelMentionSegment(target),
        createTextSegment(" "),
        createFileReferenceSegment(file),
      ],
    };
    expect(
      await resolveParts({
        literal: true,
        draft,
        modelDescriptor,
        reusablePrompts: [createPrompt()],
      }),
    ).toEqual([{ kind: "text", text: `/review ${formatModelMention(target)} @src/main.ts` }]);
  });
  test("returns text message parts for a normal draft", async () => {
    await expect(
      resolveParts({
        draft: textDraft("hello"),
        reusablePrompts: [],
        modelDescriptor,
      }),
    ).resolves.toEqual([{ kind: "text", text: "hello" }]);
  });

  const command = { id: "review", trigger: "review", title: "review", hints: ["review"] };
  const file = { id: "file-src-main", path: "src/main.ts", name: "main.ts", kind: "code" as const };
  test.each([
    {
      name: "slash command",
      segment: createSlashCommandSegment(command),
      part: { kind: "slash_command", command },
    },
    {
      name: "file reference",
      segment: createFileReferenceSegment(file),
      part: { kind: "file_reference", file },
    },
  ])("returns the part of a draft that has only a $name", async ({ segment, part }) => {
    const draft = {
      segments: [createTextSegment(""), segment, createTextSegment("")],
      attachments: [],
    };
    await expect(resolveParts({ draft, reusablePrompts: [], modelDescriptor })).resolves.toEqual([
      part,
    ]);
  });

  test("returns null for empty drafts", async () => {
    await expect(
      resolveParts({
        draft: textDraft("   "),
        reusablePrompts: [],
        modelDescriptor,
      }),
    ).resolves.toBeNull();
  });

  test("reports invalid reusable prompt drafts", async () => {
    const prompt = createPrompt();
    await expect(
      resolveParts({
        draft: {
          segments: [
            createTextSegment("before"),
            createSlashCommandSegment(toReusablePromptSlashCommand(prompt)),
          ],
          attachments: [],
        },
        reusablePrompts: [prompt],
        modelDescriptor,
      }),
    ).rejects.toThrow("Reusable prompt slash commands must be the first message item.");
  });

  test("expands reusable prompt drafts", async () => {
    const prompt = createPrompt();
    await expect(
      resolveParts({
        draft: {
          segments: [createSlashCommandSegment(toReusablePromptSlashCommand(prompt))],
          attachments: [],
        },
        reusablePrompts: [prompt],
        modelDescriptor,
      }),
    ).resolves.toEqual([{ kind: "text", text: "Review this" }]);
  });

  test("keeps a session chip in reusable prompt arguments as a session pointer", async () => {
    const prompt = createPrompt();
    const session = { workspaceId: "ws-1", kind: "workspace" as const, workspaceSessionId: "c-1" };
    const parts = await resolveParts({
      draft: {
        segments: [
          createSlashCommandSegment(toReusablePromptSlashCommand(prompt)),
          createTextSegment(" "),
          createSessionMentionSegment(session, "Plan"),
        ],
        attachments: [],
      },
      reusablePrompts: [prompt],
      modelDescriptor,
    });
    const text = parts?.map((part) => (part.kind === "text" ? part.text : "")).join("") ?? "";
    expect(text).toContain("[Session: Plan; ref=s1]");
    expect(text).toContain("<openducktor_context");
  });

  test("rejects unsupported attachments before staging", async () => {
    const stageAttachment = mock(async () => "/tmp/image.png");
    await expect(
      resolveParts({
        draft: {
          segments: [createTextSegment("look")],
          attachments: [
            createComposerAttachment(
              {
                name: "image.png",
                kind: "image",
                mime: "image/png",
                path: "/tmp/image.png",
              },
              "attachment-1",
            ),
          ],
        },
        reusablePrompts: [],
        modelDescriptor,
        stageAttachment,
      }),
    ).resolves.toBeNull();
    expect(stageAttachment).not.toHaveBeenCalled();
  });

  test("rejects oversized attachments before staging", async () => {
    const stageAttachment = mock(async () => "/tmp/brief.pdf");
    const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
    Object.defineProperty(file, "size", { value: LOCAL_ATTACHMENT_BYTE_LIMIT + 1 });

    await expect(
      resolveParts({
        draft: {
          segments: [createTextSegment("review")],
          attachments: [
            createComposerAttachment(
              {
                name: "brief.pdf",
                kind: "pdf",
                mime: "application/pdf",
                file,
              },
              "attachment-1",
            ),
          ],
        },
        reusablePrompts: [],
        modelDescriptor,
        stageAttachment,
      }),
    ).resolves.toBeNull();
    expect(stageAttachment).not.toHaveBeenCalled();
  });

  test("rejects attachments when the runtime cannot encode them", async () => {
    const stageAttachment = mock(async () => "/tmp/brief.pdf");
    await expect(
      resolveParts({
        draft: {
          segments: [createTextSegment("review")],
          attachments: [
            createComposerAttachment(
              {
                name: "brief.pdf",
                kind: "pdf",
                mime: "application/pdf",
                path: "/tmp/brief.pdf",
              },
              "attachment-1",
            ),
          ],
        },
        reusablePrompts: [],
        modelDescriptor,
        supportsAttachments: false,
        stageAttachment,
      }),
    ).resolves.toBeNull();
    expect(stageAttachment).not.toHaveBeenCalled();
  });

  test("sends a path-backed attachment with its own path", async () => {
    const attachment = {
      name: "brief.pdf",
      kind: "pdf" as const,
      mime: "application/pdf",
      path: "/tmp/brief.pdf",
    };
    await expect(
      resolveParts({
        draft: {
          segments: [createTextSegment("review")],
          attachments: [createComposerAttachment(attachment, "pdf-1")],
        },
        reusablePrompts: [],
        modelDescriptor,
      }),
    ).resolves.toEqual([
      { kind: "text", text: "review" },
      { kind: "attachment", attachment: { id: "pdf-1", ...attachment } },
    ]);
  });

  test("stages supported attachments", async () => {
    const stageAttachment = mock(async () => "/tmp/brief.pdf");
    await expect(
      resolveParts({
        draft: {
          segments: [createTextSegment("review")],
          attachments: [
            createComposerAttachment(
              {
                name: "brief.pdf",
                kind: "pdf",
                mime: "application/pdf",
                file: new File(["pdf"], "brief.pdf", { type: "application/pdf" }),
              },
              "attachment-1",
            ),
          ],
        },
        reusablePrompts: [],
        modelDescriptor,
        stageAttachment,
      }),
    ).resolves.toEqual([
      { kind: "text", text: "review" },
      {
        kind: "attachment",
        attachment: {
          id: "attachment-1",
          kind: "pdf",
          mime: "application/pdf",
          name: "brief.pdf",
          path: "/tmp/brief.pdf",
        },
      },
    ]);
    expect(stageAttachment).toHaveBeenCalledTimes(1);
  });
});

test("resolves restored mentions per profile and uses the cached effort list at send", async () => {
  const load = mock(async ({ runtimeProfileId }: { runtimeProfileId?: string | undefined }) => ({
    models: {
      status: "available" as const,
      catalog: {
        models: [
          { ...modelDescriptor, variants: runtimeProfileId === "team" ? ["low", "high"] : [] },
        ],
        defaultModelsByProvider: {},
      },
    },
  }));
  const connection = createTestClientConnection({ client: { agentRuntimeLoadCatalog: load } });
  const scope = { runnerId: TEST_RUNNER_ID, workspaceId: "repo", workingDirectory: "/repo" };
  const draft = {
    segments: ["team", "personal", "team"].map((runtimeProfileId) =>
      createModelMentionSegment({
        runtimeKind: "codex",
        runtimeProfileId,
        providerId: "openai",
        modelId: "gpt-5",
      }),
    ),
  };
  try {
    const resolved = await prepareSubmissionDraft(connection, scope, draft);
    const parts = await resolveParts({ draft: resolved, modelDescriptor, reusablePrompts: [] });
    const text = parts?.[0];
    if (text?.kind !== "text") throw new Error("Missing message");
    expect(modelMentions(text.text).map((m) => m.target.efforts)).toEqual([
      ["low", "high"],
      [],
      ["low", "high"],
    ]);
    await prepareSubmissionDraft(connection, scope, draft);
    expect(load).toHaveBeenCalledTimes(2);
    expect(draft.segments[0]?.target).not.toHaveProperty("efforts");
  } finally {
    await connection.dispose();
  }
});

test("a draft cannot resolve mentions against another runner's catalog", async () => {
  const connection = createTestClientConnection();
  try {
    const scope = submissionScope(TEST_RUNNER_ID, {
      directory: null,
      modelCheckout: { runnerId: "other", workspaceId: "demo", repoPath: "/repo" },
    });
    const draft = {
      segments: [
        createModelMentionSegment({
          runtimeKind: "codex",
          runtimeProfileId: "codex",
          providerId: "p",
          modelId: "atlas",
        }),
      ],
    };
    await expect(prepareSubmissionDraft(connection, scope, draft)).rejects.toThrow(
      "online checkout",
    );
  } finally {
    await connection.dispose();
  }
});

test("the chat shows a file of the draft before its upload, with its local copy", () => {
  const file = new File(["pdf"], "brief.pdf", { type: "application/pdf" });
  const parts = draftToShownParts({
    draft: {
      segments: [createTextSegment("please review")],
      attachments: [
        createComposerAttachment(
          { name: "brief.pdf", kind: "pdf", mime: "application/pdf", file },
          "attachment-1",
        ),
      ],
    },
    literal: false,
    reusablePrompts: [],
  });
  expect(parts).toEqual([
    { kind: "text", text: "please review" },
    {
      kind: "attachment",
      attachment: expect.objectContaining({ name: "brief.pdf", path: "", file }),
    },
  ]);
});
