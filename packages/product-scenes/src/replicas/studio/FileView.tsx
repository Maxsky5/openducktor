// The view of a file tab, from task-execution-file-preview.tsx and task-execution-file-code-view.tsx:
// the header with the path, the mark of unsaved changes, Open in, Download, and the file actions,
// then the code editor of @pierre/diffs with its line numbers. A code token has the color that the
// pierre-light and pierre-dark themes give it. `edit` is the text that the visitor types into a
// line. file-view.ts moves the view.
import { AppWindowMac, Download, EllipsisVertical } from "lucide-react";
import type { ReactElement } from "react";
import { flag } from "../flag";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import "./FileView.css";

/**
 * The tones of the code tokens of the pierre themes, by the letter that a sample line writes before
 * the text of a token.
 */
const TONES = {
  k: "keyword",
  t: "storage",
  f: "function",
  v: "variable",
  d: "declaration",
  a: "parameter",
  s: "string",
  o: "operator",
  g: "tag",
  n: "attribute",
  p: "punctuation",
} as const;

export type CodeTone = (typeof TONES)[keyof typeof TONES];
export type CodeToken = { tone: CodeTone; text: string };

/**
 * The tokens of one line of code. A line writes each token as its tone letter, a colon, and its
 * text, with a bar between two tokens, such as `k:import |p:{ |v:useRef`.
 */
export function codeTokens(line: string): readonly CodeToken[] {
  if (line === "") return [];
  return line.split("|").map((part) => {
    const tone = Object.entries(TONES).find(([letter]) => part.startsWith(`${letter}:`))?.[1];
    if (!tone) throw new Error(`The code token ${part} has no tone.`);
    return { tone, text: part.slice(2) };
  });
}

/** The text that the visitor types: its line, which counts from 1, and the text itself. */
export type CodeEdit = { line: number; text: string };

function Token({ token, edit }: { token: CodeToken; edit: string | undefined }): ReactElement {
  const at = edit === undefined ? -1 : token.text.lastIndexOf(edit);
  if (edit === undefined || at < 0) return <span data-tone={token.tone}>{token.text}</span>;
  return (
    <span data-tone={token.tone}>
      {token.text.slice(0, at)}
      <span className="fv-typed" data-code-typed="">
        {edit}
      </span>
      {token.text.slice(at + edit.length)}
    </span>
  );
}

type FileViewProps = {
  path: string;
  /** The lines of the file after the edit, in the format of `codeTokens`. */
  lines: readonly string[];
  edit: CodeEdit;
};

export function FileView({ path, lines, edit }: FileViewProps): ReactElement {
  const name = path.lastIndexOf("/") + 1;
  return (
    <div className="fv" data-file-view="">
      <div className="fv-head">
        <FileTypeIcon path={path} className="fv-icon" />
        <span className="fv-path">
          <span className="fv-folder">{path.slice(0, name)}</span>
          <span className="fv-name">{path.slice(name)}</span>
        </span>
        <i className="fv-unsaved" hidden data-unsaved="" />
        <span className="fv-actions">
          <span className="fv-action">
            <AppWindowMac className="i14" />
          </span>
          <span className="fv-action">
            <Download />
          </span>
          <span className="fv-action">
            <EllipsisVertical />
          </span>
        </span>
      </div>
      <div className="fv-code">
        {lines.map((line, index) => {
          const number = index + 1;
          const editable = number === edit.line;
          return (
            // The lines never change order, so the index is a stable key.
            <div
              className="fv-line"
              data-active={flag(editable)}
              data-code-line={number}
              key={index}
            >
              <span className="fv-number">{number}</span>
              <code>
                {codeTokens(line).map((token, part) => (
                  <Token token={token} edit={editable ? edit.text : undefined} key={part} />
                ))}
              </code>
            </div>
          );
        })}
      </div>
    </div>
  );
}
