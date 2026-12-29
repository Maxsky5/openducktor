import { lazyDialog } from "@/lib/lazy-dialog";

export const { Dialog: LinkWorkspaceDialog, preload: preloadLinkWorkspaceDialog } = lazyDialog(() =>
  import("./link-workspace-dialog").then((module) => module.LinkWorkspaceDialog),
);
