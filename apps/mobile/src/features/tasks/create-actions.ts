import type { WorkspaceRecord } from "@openducktor/contracts";
import {
  issueImportActionLabel,
  issueImportBlockedReason,
} from "@openducktor/frontend-core/tasks/issue-import/issue-import-provider";
import { useOffersNoProject } from "@openducktor/frontend-core/workspaces/use-no-project";
import { UNUSED_NO_PROJECT_WORKSPACE } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useRouter } from "expo-router";
import { useFeedbackStore } from "@/app-shell/app-services";
import { useOpenNewChat } from "@/features/new-chat/use-open-workspace-chat";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { useBoardAvailability } from "./board/use-board-availability";
import { routes } from "@/navigation/routes";
import { haptics } from "@/ui/haptics";
import type { IconName } from "@/ui/icon";

type CreateActionId = "task" | "chat" | "import";

export type CreateAction = {
  id: CreateActionId;
  label: string;
  accessibilityLabel: string;
  icon: IconName;
  /** Why the action cannot run now, or null when it can. */
  blockedReason: string | null;
};

const NO_WORKSPACE = "Open a workspace on the host first.";

/** The title of the notice of a blocked action. The blocked reason is its text. */
const BLOCKED_TITLES = {
  task: "New task not available",
  chat: "New session not available",
  import: "Import not available",
} satisfies Record<CreateActionId, string>;

const workspaceActions = (
  creationBlockedReason: string | null,
  importLabel: string,
  importBlockedReason: string | null,
): CreateAction[] => [
  {
    id: "task",
    label: "New Task",
    accessibilityLabel: "New task",
    icon: "clipboard-list",
    blockedReason: creationBlockedReason,
  },
  {
    id: "chat",
    label: "New Session",
    accessibilityLabel: "New session",
    icon: "message-circle-plus",
    blockedReason: null,
  },
  {
    id: "import",
    label: "Import",
    accessibilityLabel: importLabel,
    icon: "download",
    blockedReason: importBlockedReason ?? creationBlockedReason,
  },
];

/**
 * The create actions without a workspace. A new session can work without a project once the host
 * answered that it has no open workspace. Each other action says to open a workspace first.
 */
export const useNoWorkspaceCreateActions = (): readonly CreateAction[] => {
  const offersNoProject = useOffersNoProject();
  const { isLoading, error } = useMobileWorkspaces();
  const startsSession = offersNoProject && !isLoading && error === null;
  return workspaceActions(NO_WORKSPACE, "Import", NO_WORKSPACE).map((action) =>
    action.id === "chat" && !startsSession ? { ...action, blockedReason: NO_WORKSPACE } : action,
  );
};

/** The create actions of a workspace, with the availability that the board also uses. */
export const useWorkspaceCreateActions = (workspace: WorkspaceRecord): CreateAction[] => {
  const { creationBlockedReason, importState } = useBoardAvailability(workspace);
  return workspaceActions(
    creationBlockedReason,
    issueImportActionLabel(importState),
    issueImportBlockedReason(importState),
  );
};

/**
 * Opens the sheet of an action, or tells why the action cannot run now. Without a workspace, only
 * New Session can run, in No project.
 */
export const useRunCreateAction = (workspaceId: string | null, onClose: () => void) => {
  const router = useRouter();
  const openNewChat = useOpenNewChat();
  const { feedback } = useFeedbackStore();
  return (action: CreateAction): void => {
    if (action.blockedReason !== null) {
      haptics.error();
      feedback.show("info", BLOCKED_TITLES[action.id], { description: action.blockedReason });
      return;
    }
    haptics.selection();
    onClose();
    if (workspaceId === null) {
      openNewChat(UNUSED_NO_PROJECT_WORKSPACE.workspaceId);
      return;
    }
    if (action.id === "task") router.push(routes.newTask(workspaceId));
    if (action.id === "chat") openNewChat(workspaceId);
    if (action.id === "import") router.push(routes.importIssues(workspaceId));
  };
};
