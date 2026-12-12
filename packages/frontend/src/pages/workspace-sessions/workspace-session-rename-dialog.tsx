import type { WorkspaceSession } from "@openducktor/contracts";
import { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import {
  useRenameWorkspaceSession,
  workspaceSessionRenameInitialTitle,
} from "@openducktor/frontend-core/workspace-sessions/workspace-session-rename";
import type { ReactElement } from "react";
import { SessionRenameDialog } from "@/components/features/agents/session-rename-dialog";

type Props = {
  open: boolean;
  workspaceId: string;
  record: WorkspaceSession;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
};

export function WorkspaceSessionRenameDialog({
  open,
  workspaceId,
  record,
  onClose,
  onCloseAutoFocus,
}: Props): ReactElement {
  const mounted = useMountedRef();
  const rename = useRenameWorkspaceSession({
    workspaceId,
    sessionId: record.id,
    onRenamed: () => {
      if (mounted.current) onClose();
    },
  });
  return (
    <SessionRenameDialog
      kind="workspace"
      open={open}
      initialTitle={workspaceSessionRenameInitialTitle(record)}
      isPending={rename.isPending}
      error={rename.error}
      onSave={rename.mutate}
      onClose={onClose}
      onCloseAutoFocus={onCloseAutoFocus}
    />
  );
}
