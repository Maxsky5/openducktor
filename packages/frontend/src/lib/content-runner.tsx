import { createContext, use, type PropsWithChildren, useLayoutEffect, useRef } from "react";
import type { BrowserLinkSource } from "@openducktor/frontend-core/browser/browser-links";
import { LocalImageRunnerContext } from "@openducktor/frontend-core/queries/local-image-runner";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { WorkspaceScopeContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useBrowserLinkSource } from "./use-browser-link-source";

const ContentLinks = createContext<BrowserLinkSource | undefined>(undefined);
export const useContentLinks = () => use(ContentLinks);

type ContentProps = PropsWithChildren<{
  runnerId: string | null;
  workspaceId?: string | null | undefined;
}>;

export function ContentRunner({
  runnerId,
  workspaceId,
  children,
  linkRunnerId = runnerId,
}: ContentProps & { linkRunnerId?: string | null }) {
  const active = use(WorkspaceScopeContext)?.activeWorkspace;
  const source = useBrowserLinkSource(
    linkRunnerId,
    workspaceId === undefined ? active?.workspaceId : workspaceId,
  );
  return (
    <ContentLinks value={source}>
      <LocalImageRunnerContext value={runnerId}>{children}</LocalImageRunnerContext>
    </ContentLinks>
  );
}

export function TaskContentRunner(props: ContentProps) {
  const workspace = use(WorkspaceScopeContext)?.workspaces.find(
    (w) => w.workspaceId === props.workspaceId,
  );
  const selected = useRunnerSelection(workspace, { runnerId: props.runnerId });
  return (
    <ContentRunner
      {...props}
      linkRunnerId={props.runnerId ?? (workspace ? selected.runnerId : null)}
    />
  );
}

/** A terminal stays mounted when the connection state changes. */
export function useTerminalLinks(runnerId: string, workspaceId?: string | null) {
  const workspace = use(WorkspaceScopeContext)?.activeWorkspace;
  const source = useBrowserLinkSource(runnerId, workspaceId ?? workspace?.workspaceId);
  const current = useRef(source);
  useLayoutEffect(() => {
    current.current = source;
  }, [source]);
  return current;
}
