import type { AgentSessionIdentity } from "@openducktor/frontend-core/types/agent-orchestrator";
import { routes, type WorkOwnerParams } from "@/navigation/routes";
import { buildTerminalRouteParams } from "@/navigation/terminal-route-params";
import type { IconName } from "@/ui/icon";

type WorkViewLinkKey = "changes" | "files" | "artifacts" | "checks" | "browser" | "terminals";

export type WorkViewLink = {
  key: WorkViewLinkKey;
  label: string;
  icon: IconName;
  route:
    | ReturnType<typeof routes.changes>
    | ReturnType<typeof routes.files>
    | ReturnType<typeof routes.artifacts>
    | ReturnType<typeof routes.checks>
    | ReturnType<typeof routes.browser>
    | ReturnType<typeof routes.terminals>;
};

export type WorkViewLinkSessionContext = {
  sessionIdentity?: AgentSessionIdentity | undefined;
  readOnly?: boolean | undefined;
};

/**
 * The work views of a session owner. Only tasks have Artifacts and CI Checks.
 */
export const buildWorkViewLinks = (
  owner: WorkOwnerParams | null,
  sessionContext?: WorkViewLinkSessionContext,
): WorkViewLink[] => {
  if (!owner) return [];
  const links: WorkViewLink[] = [
    { key: "changes", label: "Changes", icon: "file-diff", route: routes.changes(owner) },
    { key: "files", label: "Files", icon: "folder", route: routes.files(owner) },
  ];
  if ("taskId" in owner) {
    links.push(
      {
        key: "artifacts",
        label: "Artifacts",
        icon: "files",
        route: routes.artifacts(owner.workspaceId, owner.taskId),
      },
      {
        key: "checks",
        label: "CI Checks",
        icon: "circle-check",
        route: routes.checks(owner.workspaceId, owner.taskId),
      },
    );
  }
  links.push({
    key: "terminals",
    label: "Terminals",
    icon: "terminal",
    route: routes.terminals(
      buildTerminalRouteParams(owner, {
        originSession: sessionContext?.sessionIdentity,
        readOnly: sessionContext?.readOnly,
      }),
    ),
  });
  links.push({ key: "browser", label: "Browser", icon: "globe", route: routes.browser(owner) });
  return links;
};
