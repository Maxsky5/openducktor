import { Stack } from "expo-router";
import type { ReactElement, ReactNode } from "react";
import { Screen } from "@/ui/screen";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";
import { useWorkOwnerRef } from "./use-work-owner-ref";
import { hasWorkspaceCheckout } from "./work-owner-model";
import {
  type CheckedOutWorkOwner,
  type WorkOwner,
  WorkOwnerProvider,
  useWorkOwner,
} from "./work-owner-context";
import { WorkspaceCheckoutMissingState } from "@/features/workspaces/no-open-workspace";

type WorkOwnerScreenBaseProps = {
  /** The header title while the owner loads. */
  title: string;
  /** True when the screen shows changes. See `WorkOwnerProvider`. */
  diffs: boolean;
  /** The screen background. Grouped screens show inset list sections. */
  background?: "plain" | "grouped" | undefined;
  /**
   * The skeleton of the screen while the owner loads, the same one that the screen shows while
   * its own content loads. Without it, the screen shows a delayed spinner.
   */
  skeleton?: ReactElement | undefined;
};

export type WorkOwnerScreenProps = WorkOwnerScreenBaseProps &
  (
    | { needsCheckout?: false; children: (owner: WorkOwner) => ReactNode }
    | {
        /** The views read the repository folder, so a workspace without one shows a failure. */
        needsCheckout: true;
        children: (owner: CheckedOutWorkOwner) => ReactNode;
      }
  );

type OwnerContent = (owner: WorkOwner) => ReactNode;

/**
 * A work view screen. It reads the owner from the route, shows the loading and error states of
 * the owner, and renders `children` with the ready owner. The connection banner stays on top.
 */
export function WorkOwnerScreen(props: WorkOwnerScreenProps): ReactElement {
  const { title, diffs, background = "plain", skeleton } = props;
  const ownerRef = useWorkOwnerRef();
  if (!ownerRef) {
    return (
      <Screen background={background}>
        <Stack.Screen options={{ title }} />
        <EmptyState
          icon="link-off"
          title="Incomplete Link"
          message="It does not name a task or session. Open the view again from its task or session."
        />
      </Screen>
    );
  }
  return (
    <WorkOwnerProvider ownerRef={ownerRef} diffs={diffs}>
      <WorkOwnerStates title={title} background={background} skeleton={skeleton}>
        {props.needsCheckout ? checkedOutContent(title, props.children) : props.children}
      </WorkOwnerStates>
    </WorkOwnerProvider>
  );
}

const checkedOutContent =
  (title: string, children: (owner: CheckedOutWorkOwner) => ReactNode): OwnerContent =>
  (owner) => {
    if (hasWorkspaceCheckout(owner)) return children(owner);
    return (
      <>
        <Stack.Screen options={{ title }} />
        <WorkspaceCheckoutMissingState workspace={owner.workspace} />
      </>
    );
  };

function WorkOwnerStates({
  title,
  background,
  skeleton,
  children,
}: {
  title: string;
  background: "plain" | "grouped";
  skeleton: ReactElement | undefined;
  children: OwnerContent;
}): ReactElement {
  const state = useWorkOwner();
  if (state.status === "ready")
    return <Screen background={background}>{children(state.owner)}</Screen>;
  let content: ReactElement;
  if (state.status === "loading") {
    content = skeleton ?? <LoadingState label={state.label} />;
  } else {
    content = (
      <ErrorState title={state.title} message={state.message} onRetry={state.retry ?? undefined} />
    );
  }
  return (
    <Screen background={background}>
      <Stack.Screen options={{ title }} />
      {content}
    </Screen>
  );
}
