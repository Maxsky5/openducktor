// The header of the workflow editor, from editor-header.tsx and version-switcher.tsx in
// packages/frontend/src/features/workflows/editor: the back button, the toggles of the element list
// and of the right panel, each at the edge over its panel, the workflow name, the version menu
// button with the status of workflow-status-text.ts, the save status, Undo, Redo, the menu of more
// commands, and Publish while the workflow has a draft. A scene sets `data-tone` on the version
// button, `data-saving` on the save status, `data-disabled` on Undo, and `hidden` on Publish.
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Ellipsis,
  Loader2,
  PanelLeftClose,
  PanelRightClose,
  PanelRightOpen,
  Redo2,
  Undo2,
  Upload,
} from "lucide-react";
import type { ReactElement } from "react";
import { flag } from "../flag";
import { Button } from "../ui/Button";
import { HEADER_TEXT, versionLabel } from "./text";
import "./EditorHeader.css";

type EditorHeaderProps = { workflow: string; version: number; panels?: boolean };

export function EditorHeader({
  workflow,
  version,
  panels = false,
}: EditorHeaderProps): ReactElement {
  return (
    <div className="wfe-header">
      <span className="wfe-icon-button">
        <ArrowLeft />
      </span>
      <span className="wfe-rule" />
      <span className="wfe-toggle" data-open="">
        <PanelLeftClose />
      </span>
      <span className="wfe-name">{workflow}</span>
      <span className="wfe-version" data-version="" data-tone="published">
        <span className="wfe-version-dot" data-version-dot="" />
        <span data-version-label="">{versionLabel(version, false)}</span>
        <ChevronDown className="i14" />
      </span>
      <div className="wfe-commands">
        <span className="wfe-save" data-save="">
          <Loader2 className="i14 spin wfe-saving-icon" />
          <Check className="i14 wfe-saved-icon" />
          <span data-save-text="">{HEADER_TEXT.saved}</span>
        </span>
        <span className="wfe-icon-button" data-undo="" data-disabled="">
          <Undo2 />
        </span>
        <span className="wfe-icon-button" data-disabled="">
          <Redo2 />
        </span>
        <span className="wfe-icon-button wfe-more">
          <Ellipsis />
        </span>
        <span className="wfe-publish" data-publish="" hidden>
          <Button size="sm" data-publish-button="">
            <Upload className="i14" />
            {HEADER_TEXT.publish}
          </Button>
        </span>
      </div>
      <span className="wfe-toggle" data-open={flag(panels)}>
        {panels ? <PanelRightClose /> : <PanelRightOpen />}
      </span>
    </div>
  );
}
