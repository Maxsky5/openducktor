import type { AgentNativeFileReference } from "@openducktor/contracts";
import type { ReactElement } from "react";

export function AgentNativeFileReferenceView({
  file,
}: {
  file: AgentNativeFileReference;
}): ReactElement {
  const displayName = file.name ?? "Native file";
  const showCodeUri = Boolean(file.uri && !file.uri.startsWith("data:"));

  return (
    <div className="flex flex-col gap-1 text-xs text-foreground">
      <span>
        {displayName}
        {file.mime ? ` (${file.mime})` : ""}
      </span>
      {showCodeUri ? <code className="break-all text-muted-foreground">{file.uri}</code> : null}
      {file.downloadUri ? (
        <a href={file.downloadUri} download={file.name ?? "attachment"} className="w-fit underline">
          Download attachment
        </a>
      ) : null}
      {file.unavailableReason ? (
        <p className="text-muted-foreground">{file.unavailableReason}</p>
      ) : null}
    </div>
  );
}
