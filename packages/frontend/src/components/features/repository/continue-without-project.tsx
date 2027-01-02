import { useOffersNoProject } from "@openducktor/frontend-core/workspaces/use-no-project";
import type { ComponentProps, ReactElement } from "react";
import { NO_PROJECT_ICON } from "@/components/layout/workspace-tile";
import { FooterAction } from "./footer-action";

/** Starts in No project in place of a repository. An older host does not offer it. */
export function ContinueWithoutProject(
  props: Pick<ComponentProps<typeof FooterAction>, "disabled" | "onClick" | "pending">,
): ReactElement | null {
  const isOffered = useOffersNoProject();
  return isOffered ? (
    <FooterAction icon={NO_PROJECT_ICON} label="Continue without a project" {...props} />
  ) : null;
}
