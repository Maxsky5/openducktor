import { MODEL_UNAVAILABLE_GUIDANCE } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import type { ComposerPredictionModel } from "@openducktor/frontend-core/sessions/composer/composer-prediction";
import { useSessionMentionSource } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import type { AgentChatComposerDraft } from "@openducktor/frontend-core/drafts/agent-chat-composer-draft";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import type { TerminalExcerpt } from "@openducktor/frontend-core/terminals/terminal-excerpt";
import { ComposerChips } from "./composer-chip-view";
import { type HTMLAttributes, type ReactElement, type Ref, useId, useRef } from "react";
import type { AgentChatComposerPromptRecall } from "../agent-chat-prompt-recall";
import { ModelMentionScopeContext } from "../agent-chat-model-mention-context";
import type { ComposerCatalog } from "./composer-catalog";
import type { ComposerSubmitKey } from "./composer-keymap";
import { composerMenuOptionId } from "./composer-menu-list";
import { ComposerMenuView } from "./composer-menu-view";
import { ComposerEditorCell, ComposerPlaceholder } from "./composer-placeholder";
import { useComposerEditor } from "./use-composer-editor";

export type ComposerEditorHandle = {
  /** Gives the editor the focus, with the caret at its last place. Returns false when it cannot. */
  focus: () => boolean;
  /** Tells if the editor or a control in it has the focus. */
  hasFocus: () => boolean;
  /** Inserts a terminal excerpt at the caret, as one undo step. Returns false when it cannot. */
  insert: (excerpt: TerminalExcerpt) => boolean;
};

export type ComposerEditorProps = {
  ref?: Ref<ComposerEditorHandle> | undefined;
  /** Names the draft. Another key starts a new undo history, so a draft never returns in another one. */
  draftKey: string;
  draft: AgentChatComposerDraft;
  onDraftChange: (draft: AgentChatComposerDraft) => void;
  /** A form field uses Enter for a line break and leaves the submission to the form. */
  onSubmit: ((key: ComposerSubmitKey) => void) | null;
  onAddFiles: (files: File[]) => void;
  catalog: ComposerCatalog;
  placeholder: string;
  disabled: boolean;
  promptRecall?: AgentChatComposerPromptRecall | undefined;
  /** The predicted next prompt that shows in place of the placeholder. Only session composers have it. */
  prediction?: ComposerPredictionModel | null | undefined;
  /** How the editor shows as a field of the page around it. */
  field?: ComposerEditorField | undefined;
};

type ComposerEditorField = Pick<
  HTMLAttributes<HTMLElement>,
  "id" | "title" | "className" | "aria-label" | "aria-invalid" | "aria-describedby"
>;

/**
 * The text field of a message: text, chips, and the menus that insert them. The draft is the only
 * format that goes in and out of it.
 */
export function ComposerEditor(props: ComposerEditorProps): ReactElement {
  const { catalog, disabled, draft, draftKey, placeholder, prediction = null } = props;
  const mentions = useSessionMentionSource(catalog.sessionMentionScope, draft);
  const listboxId = useId();
  const predictionTextId = useId();
  const menuRef = useRef<HTMLDivElement>(null);
  const { editor, hostRef, chips, menus, pickRow, focus, focusEnd, acceptPrediction } =
    useComposerEditor({
      ...props,
      resolvePastedText: mentions.resolvePastedText,
      menuRef,
      readAria: (menu) => ({
        "aria-expanded": String(menu !== null),
        ...(menu && { "aria-controls": listboxId }),
        ...(menu &&
          menu.items.length > 0 && {
            "aria-activedescendant": composerMenuOptionId(listboxId, menu.activeIndex),
          }),
        ...(prediction && { "aria-describedby": predictionTextId }),
      }),
    });
  const { menu } = menus;
  const namesUnavailableModel = draft.segments.some(
    (segment) =>
      segment.kind === "model_mention" && mentions.chipDisplays[segment.id]?.unavailable === true,
  );

  return (
    <div
      role="presentation"
      className="relative"
      // A dialog around the editor can cancel Escape before the editor gets it.
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
        if (menu) {
          menus.dismiss();
          focus();
        } else if (prediction && !disabled) prediction.suppress();
        else return;
        event.preventDefault();
      }}
    >
      {/*
       * The editor and its menu form one focus group. The menu stays open while the focus moves in
       * the group. The wrapper adds no box of its own.
       */}
      <div
        ref={menuRef}
        className="contents"
        onBlur={(event) => {
          const target = event.relatedTarget;
          if (event.currentTarget.contains(target) || editor.view.dom.contains(target)) return;
          menus.close();
        }}
      >
        {menu ? (
          <ComposerMenuView
            menu={menu}
            listboxId={listboxId}
            workspaceId={catalog.pullRequestSource?.workspace.workspaceId ?? null}
            onSelect={pickRow}
          />
        ) : null}
      </div>
      <ComposerEditorCell
        draftKey={draftKey}
        prediction={prediction}
        disabled={disabled}
        onPressBelowEditor={focusEnd}
      >
        <ComposerPlaceholder
          prediction={prediction}
          predictionTextId={predictionTextId}
          placeholder={draftHasMeaningfulContent(draft) ? null : placeholder}
          onAcceptPrediction={acceptPrediction}
        />
        <div ref={hostRef} className="relative z-10 col-start-1 row-start-1 min-w-0 self-start" />
        <ModelMentionScopeContext value={catalog.sessionMentionScope}>
          <ComposerChips chips={chips} />
        </ModelMentionScopeContext>
      </ComposerEditorCell>
      {namesUnavailableModel ? (
        <p role="status" className="px-3 pb-2 text-xs text-warning-muted">
          {MODEL_UNAVAILABLE_GUIDANCE}
        </p>
      ) : null}
    </div>
  );
}
