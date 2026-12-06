import type { CodeViewFileItem, CodeViewItem, CodeViewOptions, FileContents } from "@pierre/diffs";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { PIERRE_DIFF_THEME } from "@/lib/diff/pierre-config";
import type { EditorFocus } from "@/types/editor-focus";
import {
  type CSSProperties,
  type ReactElement,
  type RefObject,
  useLayoutEffect,
  useMemo,
} from "react";
import { useTheme } from "@/components/layout/theme-provider";
import { useShellPlatform } from "@/lib/shell-platform";
import {
  CodeView,
  EditProvider,
  type TaskExecutionEditorOptions,
} from "./task-execution-file-preview-pierre";

/**
 * Tells whether an editor that opens takes keyboard focus. A view without focus requests gives it
 * to the code editor and not to the Markdown editor.
 */
export type TakeFocusOnOpen = (editor: "code" | "markdown") => boolean;

export type CodeViewFile = {
  id: string;
  file: FileContents;
  numberColumnWidth: string;
};

type TaskExecutionFileCodeViewProps = {
  file: CodeViewFile;
  editable: boolean;
  version: number;
  editorRef: RefObject<EditorFocus | null>;
  takeFocusOnOpen: TakeFocusOnOpen;
  onItemEditChange(item: CodeViewItem<undefined>, file: FileContents): void;
};

export function TaskExecutionFileCodeView({
  file,
  editable,
  version,
  editorRef,
  takeFocusOnOpen,
  onItemEditChange,
}: TaskExecutionFileCodeViewProps): ReactElement {
  const { appearance } = useTheme();
  const { editorClipboard } = useShellPlatform();
  const options = useMemo<CodeViewOptions<undefined, undefined>>(
    () => ({
      theme: PIERRE_DIFF_THEME,
      themeType: appearance,
      overflow: "wrap",
      disableFileHeader: true,
      // A file can turn editable later. The edit mode then reuses the rendered lines.
      useTokenTransformer: true,
      itemMetrics: {
        lineHeight: LINE_HEIGHT,
        spacing: PADDING,
        paddingTop: PADDING,
        paddingBottom: PADDING,
      },
      layout: {
        paddingTop: 0,
        paddingBottom: 0,
        gap: 0,
      },
      unsafeCSS: GUTTER_CSS,
    }),
    [appearance],
  );
  const style = useMemo<CSSProperties>(
    () => ({
      ...BASE_STYLE,
      "--file-preview-number-column-width": file.numberColumnWidth,
      backgroundColor: "var(--diffs-bg)",
      colorScheme: appearance,
    }),
    [appearance, file.numberColumnWidth],
  );
  const editorOptions = useMemo<TaskExecutionEditorOptions>(() => {
    const editorOptions: TaskExecutionEditorOptions = {
      onAttach(attachedEditor) {
        editorRef.current = attachedEditor;
        if (takeFocusOnOpen("code")) {
          attachedEditor.focus({ lineNumber: "first-visible", preventScroll: true });
        }
      },
    };
    if (editorClipboard) {
      editorOptions.clipboard = editorClipboard;
    }
    return editorOptions;
  }, [editorClipboard, editorRef, takeFocusOnOpen]);

  const items = useMemo<CodeViewFileItem[]>(
    () => [{ id: file.id, type: "file", file: file.file, edit: editable, version }],
    [editable, file, version],
  );
  useLayoutEffect(
    () => () => {
      editorRef.current = null;
    },
    [editorRef],
  );
  return (
    <EditProvider createEditor={createEditor}>
      <CodeView
        className="h-full min-h-0 overflow-auto"
        style={style}
        items={items}
        options={options}
        editorOptions={editorOptions}
        onItemEditChange={onItemEditChange}
      />
    </EditProvider>
  );
}

const BACKGROUNDS = { dark: "#0a0a0a", light: "#ffffff" } as const;
const LINE_HEIGHT = 18;
const PADDING = 8;
const createEditor: EditorFactory<undefined, undefined> = (editorType, options, editStateKey) =>
  new Editor(editorType, options, editStateKey);
type CodeViewCssProperties = CSSProperties & Record<`--diffs-${string}`, string | number>;
const BASE_STYLE: CodeViewCssProperties = {
  "--diffs-light-bg": BACKGROUNDS.light,
  "--diffs-dark-bg": BACKGROUNDS.dark,
  "--diffs-bg": "light-dark(var(--diffs-light-bg), var(--diffs-dark-bg))",
  "--diffs-font-size": "12px",
  "--diffs-line-height": `${LINE_HEIGHT}px`,
  "--diffs-gap-block": `${PADDING}px`,
  "--diffs-scrollbar-gutter-override": "0px",
  "--diffs-tab-size": 2,
};

const GUTTER_CSS = `
[data-column-number],
[data-gutter-buffer] {
  padding-left: 0.5ch;
  padding-right: 0.75ch;
}

[data-file] {
  --diffs-grid-number-column-width: var(--file-preview-number-column-width);
}
`;
