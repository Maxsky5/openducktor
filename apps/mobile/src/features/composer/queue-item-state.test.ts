import { describe, expect, test } from "bun:test";
import { type AgentQueuedMessage, appendWorkflowEditorContext } from "@openducktor/contracts";
import { BLOCKED_ON_INPUT_REASON, type AgentModelAttachmentSupport } from "@openducktor/core";
import { userMessagePartsToComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { formatCitationsBlock } from "@openducktor/frontend-core/citations/chat-citation-block";
import { resolveAttachmentPickers } from "./composer-attachments";
import {
  DELIVERY_UNKNOWN_NOTE,
  buildQueueItemView,
  queueCardLabel,
  resolveQueuedMessageEditState,
} from "./queue-item-state";

const WORKFLOW_CONTEXT = {
  workflowId: "bug-fix",
  name: "Bug fix",
  source: "custom" as const,
  hasDraft: true,
  version: null,
};

const base = {
  submissionId: "submission-1",
  parts: [{ kind: "text" as const, text: "Also update the docs" }],
  queuedAt: "2026-10-19T10:00:00.000Z",
};

const entry = (
  state: Exclude<AgentQueuedMessage["state"], "editing"> = "queued",
): AgentQueuedMessage => ({ ...base, state });

const idleSteer = {
  steerBlockedReason: null,
  runningTurnModel: null,
  isSessionWorking: false,
  isWaitingInput: false,
};

const view = (
  message: AgentQueuedMessage,
  overrides: Partial<Parameters<typeof buildQueueItemView>[1]> = {},
) =>
  buildQueueItemView(message, {
    steerContext: idleSteer,
    actionRuns: false,
    commandsOpen: true,
    ...overrides,
  });

describe("buildQueueItemView", () => {
  test("offers Steer now, Edit, and Remove for a queued message", () => {
    expect(view(entry())).toMatchObject({
      preview: "Also update the docs",
      statusLabel: "Queued",
      note: null,
      canSteer: true,
      canEdit: true,
      canRemove: true,
    });
  });

  test("shows a workflow editor chat message without its open workflow", () => {
    const message: AgentQueuedMessage = {
      ...entry(),
      parts: [
        { kind: "text", text: appendWorkflowEditorContext("Add a QA state", WORKFLOW_CONTEXT) },
      ],
    };

    expect(view(message)).toMatchObject({
      preview: "Add a QA state",
      parts: [{ kind: "text", text: "Add a QA state" }],
    });
  });

  test("shows Delivery unknown and offers no resend or remove", () => {
    expect(view(entry("acceptance_unknown"))).toMatchObject({
      statusLabel: "Delivery unknown",
      note: DELIVERY_UNKNOWN_NOTE,
      canSteer: false,
      canEdit: false,
      canRemove: false,
    });
  });

  test("shows a message on its way without actions", () => {
    expect(view(entry("steering"))).toMatchObject({
      statusLabel: "Steering…",
      canSteer: false,
      canEdit: false,
      canRemove: false,
    });
  });

  test("closes Steer now with the reason while the session waits for input", () => {
    expect(view(entry(), { steerContext: { ...idleSteer, isWaitingInput: true } })).toMatchObject({
      canSteer: false,
      steerBlockedReason: BLOCKED_ON_INPUT_REASON,
      canEdit: true,
    });
  });

  test("closes every action while the action runs or the host is not connected", () => {
    expect(view(entry(), { actionRuns: true })).toMatchObject({
      canSteer: false,
      canEdit: false,
      canRemove: false,
    });
    expect(view(entry(), { commandsOpen: false })).toMatchObject({
      canSteer: false,
      canRemove: false,
    });
  });

  test("marks an edit and keeps the last delivery failure", () => {
    expect(
      view({
        ...base,
        state: "editing",
        editId: "edit-1",
        error: "The runtime refused the message.",
      }),
    ).toMatchObject({
      isEditing: true,
      statusLabel: "Editing",
      error: "The runtime refused the message.",
    });
  });
});

describe("queueCardLabel", () => {
  const failed = view({ ...entry(), error: "The runtime refused the message." });

  test("reads the last delivery failure on a closed and an open stack", () => {
    expect(queueCardLabel(failed, { spread: false, count: 2 })).toBe(
      "2 queued messages. Also update the docs. Failed: The runtime refused the message.",
    );
    expect(queueCardLabel(failed, { spread: true, count: 2 })).toBe(
      "Queued: Also update the docs. Failed: The runtime refused the message.",
    );
  });

  test("reads why a message with an unknown delivery offers no action", () => {
    expect(queueCardLabel(view(entry("acceptance_unknown")), { spread: true, count: 1 })).toBe(
      `Delivery unknown: Also update the docs. ${DELIVERY_UNKNOWN_NOTE}`,
    );
  });
});

describe("resolveQueuedMessageEditState", () => {
  test("saves a message without text that keeps cited passages", () => {
    const options = {
      attachmentSupport: undefined,
      attachmentUnavailableReason: null,
      commandsOpen: true,
      isPending: false,
    };
    const empty = userMessagePartsToComposerDraft([]);
    expect(resolveQueuedMessageEditState(empty, { ...options, hasCitations: true }).canSave).toBe(
      true,
    );
    expect(resolveQueuedMessageEditState(empty, { ...options, hasCitations: false }).canSave).toBe(
      false,
    );
  });

  test("blocks attachment saves until model support is available and allows text edits", () => {
    const textDraft = userMessagePartsToComposerDraft(base.parts);
    const attachmentDraft = userMessagePartsToComposerDraft([
      ...base.parts,
      {
        kind: "attachment",
        attachment: { id: "brief", kind: "pdf", name: "brief.pdf", path: "/staged/brief.pdf" },
      },
    ]);
    const state = (draft: typeof textDraft, attachmentSupport?: AgentModelAttachmentSupport) =>
      resolveQueuedMessageEditState(draft, {
        attachmentSupport,
        attachmentUnavailableReason: resolveAttachmentPickers({
          runtimeSupportsAttachments: true,
          support: attachmentSupport,
        }).unavailableReason,
        commandsOpen: true,
        isPending: false,
        hasCitations: false,
      });

    expect(state(attachmentDraft)).toEqual({
      attachmentErrors: { brief: "The selected model does not say which attachments it takes." },
      canSave: false,
    });
    expect(state(textDraft)).toEqual({ attachmentErrors: {}, canSave: true });
    expect(state(attachmentDraft, { image: true, audio: false, video: false, pdf: false })).toEqual(
      {
        attachmentErrors: { brief: "The selected model does not support pdf attachments." },
        canSave: false,
      },
    );
    expect(state(attachmentDraft, { image: true, audio: false, video: false, pdf: true })).toEqual({
      attachmentErrors: {},
      canSave: true,
    });
  });
});

describe("queued messages with cited passages", () => {
  test("show and read the text without the block, and keep the citations", () => {
    const citation = {
      source: { kind: "reply" as const, messageId: "msg-1", textIndex: 0 },
      selector: { quote: "Run it twice.", occurrence: 0 },
      markdown: "Run it twice.",
      comment: "Why?",
    };
    const text = `Explain this.\n\n${formatCitationsBlock([citation])}`;
    const card = view({ ...entry(), parts: [{ kind: "text", text }] });
    expect(card.preview).toBe("Explain this.");
    expect(card.citations).toEqual([citation]);
    expect(queueCardLabel(card, { spread: true, count: 1 })).toBe(
      "Queued: Explain this., 1 cited passage",
    );
  });
});
