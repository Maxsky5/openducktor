import type { BrowserService } from "./browser-service-types";
import type { BrowserPrompt, BrowserPromptAnswer, BrowserPromptKind } from "@openducktor/contracts";
import { Effect, Exit } from "effect";
import { BrowserServiceError } from "./browser-service-error";
import type { BrowserTabRegistry } from "./browser-tab-registry";

type DistributiveOmit<Value, Key extends PropertyKey> = Value extends unknown
  ? Omit<Value, Key>
  : never;

export type BrowserPromptInput = DistributiveOmit<BrowserPrompt, "promptId">;

type AnswerHandler = (answer: BrowserPromptAnswer) => Effect.Effect<void, BrowserServiceError>;

export type BrowserUploadFiles = {
  stage(file: {
    name: string;
    bytes: Uint8Array;
  }): Effect.Effect<{ path: string }, BrowserServiceError>;
  discard(paths: ReadonlySet<string>): Effect.Effect<void, BrowserServiceError>;
  upload(
    tabId: string,
    paths: string[],
    staged: ReadonlySet<string>,
  ): Effect.Effect<string[], BrowserServiceError>;
};

type PromptEntry = {
  prompt: BrowserPrompt;
  onAnswer: AnswerHandler;
  staged: Set<string>;
  /** Runs when the prompt goes away without an answer, for example after a navigation. */
  dismiss: () => void;
};

export type BrowserPromptBook = ReturnType<typeof createBrowserPromptBook>;

/** Open prompts of each tab. The tab summary lists them in the order that they opened. */
export const createBrowserPromptBook = (
  registry: Pick<BrowserTabRegistry, "update">,
  newPromptId: () => string,
  files: BrowserUploadFiles,
  runJob: (job: Effect.Effect<void, BrowserServiceError>) => void,
) => {
  const byTab = new Map<string, Map<string, PromptEntry>>();

  const publish = (tabId: string): void => {
    const entries = byTab.get(tabId);
    const prompts = entries ? Array.from(entries.values(), (entry) => entry.prompt) : [];
    registry.update(tabId, (summary) => ({ ...summary, prompts }));
  };

  const add = (
    tabId: string,
    input: BrowserPromptInput,
    onAnswer: AnswerHandler,
    dismiss: (() => void) | null = null,
  ): BrowserPrompt => {
    // SAFETY: the input is one prompt variant without its ID; adding the ID gives the same variant.
    const prompt = { ...input, promptId: newPromptId() } as BrowserPrompt;
    let entries = byTab.get(tabId);
    if (!entries) {
      entries = new Map();
      byTab.set(tabId, entries);
    }
    const staged = new Set<string>();
    entries.set(prompt.promptId, {
      prompt,
      onAnswer,
      staged,
      dismiss: () => {
        if (staged.size) runJob(files.discard(staged));
        dismiss?.();
      },
    });
    publish(tabId);
    return prompt;
  };

  /** Changes an open prompt. Its ID stays, so an answer to it still reaches it. */
  const update = (
    tabId: string,
    promptId: string,
    change: (prompt: BrowserPrompt) => BrowserPrompt,
  ): void => {
    const entry = byTab.get(tabId)?.get(promptId);
    if (!entry) {
      return;
    }
    entry.prompt = { ...change(entry.prompt), promptId };
    publish(tabId);
  };

  const take = (tabId: string, promptId: string): PromptEntry | null => {
    const entries = byTab.get(tabId);
    const entry = entries?.get(promptId);
    if (!entries || !entry) {
      return null;
    }
    entries.delete(promptId);
    publish(tabId);
    return entry;
  };

  const remove = (tabId: string, promptId: string): void => {
    take(tabId, promptId)?.dismiss();
  };

  const removeKind = (tabId: string, kind: BrowserPromptKind): void => {
    const entries = byTab.get(tabId);
    if (!entries) {
      return;
    }
    const removed: PromptEntry[] = [];
    for (const [promptId, entry] of entries) {
      if (entry.prompt.kind === kind) {
        entries.delete(promptId);
        removed.push(entry);
      }
    }
    if (removed.length > 0) {
      publish(tabId);
    }
    for (const entry of removed) entry.dismiss();
  };

  const find = <Kind extends BrowserPromptKind>(
    tabId: string,
    kind: Kind,
  ): Extract<BrowserPrompt, { kind: Kind }> | null => {
    for (const entry of byTab.get(tabId)?.values() ?? []) {
      if (entry.prompt.kind === kind) {
        // SAFETY: the loop checked that this prompt has the requested kind.
        return entry.prompt as Extract<BrowserPrompt, { kind: Kind }>;
      }
    }
    return null;
  };

  const missing = (tabId: string) =>
    new BrowserServiceError({
      code: "browser_prompt_not_found",
      operation: "browser.prompt.answer",
      message: "This prompt is no longer open.",
      tabId,
    });
  const stageUpload: BrowserService["stageUpload"] = ({ tabId, promptId }, file) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        const entry = byTab.get(tabId)?.get(promptId);
        if (entry?.prompt.kind !== "file_chooser") return yield* missing(tabId);
        const staged = yield* files.stage(file);
        if (byTab.get(tabId)?.get(promptId) !== entry) {
          yield* files.discard(new Set([staged.path]));
          return yield* missing(tabId);
        }
        entry.staged.add(staged.path);
        return staged;
      }),
    );

  const answer = (
    tabId: string,
    promptId: string,
    value: BrowserPromptAnswer,
  ): Effect.Effect<void, BrowserServiceError> =>
    Effect.gen(function* () {
      const entry = byTab.get(tabId)?.get(promptId);
      if (!entry) return yield* missing(tabId);
      if (entry.prompt.kind !== value.kind) {
        return yield* new BrowserServiceError({
          code: "browser_invalid_input",
          operation: "browser.prompt.answer",
          message: `A ${entry.prompt.kind} prompt cannot take a ${value.kind} answer.`,
          tabId,
        });
      }
      take(tabId, promptId);
      if (value.kind !== "file_chooser") return yield* entry.onAnswer(value);
      const uploaded = yield* Effect.uninterruptible(
        Effect.gen(function* () {
          const result = yield* Effect.exit(files.upload(tabId, value.paths, entry.staged));
          yield* files.discard(entry.staged);
          return result;
        }),
      );
      if (Exit.isFailure(uploaded)) return yield* Effect.failCause(uploaded.cause);
      yield* entry.onAnswer({ ...value, paths: uploaded.value });
    });

  const clearTab = (tabId: string): void => {
    const entries = byTab.get(tabId);
    if (!entries) {
      return;
    }
    byTab.delete(tabId);
    publish(tabId);
    for (const entry of entries.values()) entry.dismiss();
  };

  return { add, update, remove, removeKind, find, answer, clearTab, stageUpload };
};
