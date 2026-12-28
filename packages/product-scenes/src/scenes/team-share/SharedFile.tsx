// The settings file that goes from one checkout to the other. It is not app UI. The card shows the
// text of the new file, in the colors of an added file of the Diffs tab. It then folds into the
// pill, which goes over the line of Git. The pill sits on the remote branch in the static frame,
// and `pulled` is the copy that git pull takes to the other checkout. handover.ts moves them.
import type { ReactElement } from "react";
import { HighlightedCode } from "../../replicas/studio/HighlightedCode";
import "../../replicas/studio/DiffView.css";
import { FileTypeIcon } from "../../replicas/ui/FileTypeIcon";
import { FILE_LINES, FILE_NAME } from "./sample";
import "./SharedFile.css";

function FileName(): ReactElement {
  return (
    <>
      <FileTypeIcon path={FILE_NAME} />
      <span>{FILE_NAME}</span>
    </>
  );
}

export function SharedFile(): ReactElement {
  return (
    <div className="sf-file" data-shared-file="">
      <div className="sf-card st-diff" hidden data-file-card="">
        <div className="sf-head">
          <FileName />
          <b>+{FILE_LINES.length}</b>
        </div>
        <div className="sf-lines">
          {FILE_LINES.map((line, index) => (
            // The lines of a file never change order, so the index is a stable key.
            <span className="st-line add" data-file-line="" key={index}>
              <span>{index + 1}</span>
              <code>
                <HighlightedCode line={line} />
              </code>
            </span>
          ))}
        </div>
      </div>
      <span className="sf-pill" data-file-pill="">
        <FileName />
      </span>
    </div>
  );
}

/** The copy of the file that git pull takes to the other checkout. */
export function PulledFile(): ReactElement {
  return (
    <div className="sf-file" hidden data-pulled-file="">
      <span className="sf-pill">
        <FileName />
      </span>
    </div>
  );
}
