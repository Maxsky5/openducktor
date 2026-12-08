import type { ReactElement, ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEditorSidePanel } from "./chat/editor-side-panel-context";

/** The header row of an editor outside the editor layout. */
const STANDALONE_HEADER_CLASS_NAME =
  "electron-titlebar-safe-area @container/editor-header flex h-14 shrink-0 items-center gap-3 border-b border-border px-4";

/**
 * Shows the header of the open editor in the full-width header of the editor layout, so the
 * header spans the element list, the canvas, and the right panel. An editor outside the layout
 * shows its header as its own first row.
 */
export function EditorHeaderSlot({
  children,
  inert = false,
}: {
  children: ReactNode;
  /** Whether the header takes no input, such as while the next version loads. */
  inert?: boolean;
}): ReactElement | null {
  const layout = useEditorSidePanel();
  // The wrapper keeps the header items in the flex row of the slot.
  const content = (
    <div className="contents" inert={inert}>
      {children}
    </div>
  );
  if (layout === null) return <header className={STANDALONE_HEADER_CLASS_NAME}>{content}</header>;
  if (layout.headerSlot === null) return null;
  // oxlint-disable-next-line architecture/require-page-occluder -- The header sits in its layout slot. It is not an overlay.
  return createPortal(content, layout.headerSlot);
}
