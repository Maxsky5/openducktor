import { MODEL_UNAVAILABLE_GUIDANCE } from "@openducktor/frontend-core/sessions/composer/model-mentions";
import { useSessionMentionSource } from "@openducktor/frontend-core/sessions/composer/session-mentions";
import { draftHasMeaningfulContent } from "@openducktor/frontend-core/drafts/agent-chat-composer-message-parts";
import { ComposerChips } from "./composer-chip-view";
import { type ReactElement, useId, useState } from "react";
import { ModelMentionScopeContext } from "../agent-chat-model-mention-context";
import type { ComposerEditorProps } from "./composer-editor.types";
import { ComposerFloatingMenu } from "./composer-floating-menu";
import { ComposerMenuView } from "./composer-menu-view";
import { ComposerEditorCell, ComposerPlaceholder } from "./composer-placeholder";
import { useComposerEditor } from "./use-composer-editor";

/**
 * The text field of a message: text, chips, and the menus that insert them. The draft is the only
 * format that goes in and out of it.
 */
export function ComposerEditor(props: ComposerEditorProps): ReactElement {
  const { catalog, disabled, draft, draftKey, placeholder, prediction = null } = props;
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const mentions = useSessionMentionSource(catalog.sessionMentionScope, draft);
  const listboxId = useId();
  const predictionTextId = useId();
  const { hostRef, chips, menus, pickRow, focus, focusEnd, acceptPrediction } = useComposerEditor({
    ...props,
    mentions,
    listboxId,
    predictionTextId,
  });
  const { menu } = menus;
  const namesUnavailableModel = draft.segments.some(
    (segment) =>
      segment.kind === "model_mention" && mentions.chipDisplays[segment.id]?.unavailable === true,
  );

  const menuView = menu?.status.isVisible ? (
    <ComposerMenuView
      menu={menu}
      listboxId={listboxId}
      workspaceId={catalog.pullRequestSource?.workspace.workspaceId ?? null}
      onSelect={pickRow}
    />
  ) : null;

  return (
    <div
      ref={setRoot}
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
      // The menu stays open while the focus moves between it and the editor.
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (event.currentTarget.contains(next) || next?.closest("[data-composer-menu]")) return;
        menus.close();
      }}
    >
      {menuView && props.floatsMenus && root ? (
        <ComposerFloatingMenu anchor={root}>{menuView}</ComposerFloatingMenu>
      ) : menuView ? (
        <div className="absolute bottom-full left-0 z-20 mb-2 w-full max-w-md">{menuView}</div>
      ) : null}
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
          textClassName={props.field?.textClassName}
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
