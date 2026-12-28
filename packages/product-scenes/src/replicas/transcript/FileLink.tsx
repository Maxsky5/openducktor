// A link to a file in an assistant message: the icon of the type of the file and its label, as
// markdown-html.ts and `a[data-file-link-chip]` of markdown.css draw it. A Markdown link to a path
// shows the name of the file. A path in backticks shows whole, in the font of code. A click opens
// the file in a tab of the right panel, and a right-click opens the menu of the file. The scene
// hook is the name of the file.
import type { ReactElement } from "react";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import "./FileLink.css";

type FileLinkProps = {
  path: string;
  /** The message has the path in backticks. */
  code?: boolean;
};

export function FileLink({ path, code = false }: FileLinkProps): ReactElement {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    <span className="file-link" data-file-link={name}>
      <FileTypeIcon path={path} />
      {code ? <code>{path}</code> : <span>{name}</span>}
    </span>
  );
}
