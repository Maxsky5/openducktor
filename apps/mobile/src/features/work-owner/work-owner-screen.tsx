import { toWorkOwnerParams } from "./work-owner-params";
import { BrowserOwner } from "@/rich-content/links/browser-owner";
import { Stack } from "expo-router";
import type { ReactElement, ReactNode } from "react";
import { RunnerProblem } from "@/features/runners/runner-problem";
import { Screen } from "@/ui/screen";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";
import { useWorkOwnerRef } from "./use-work-owner-ref";
import { hasReadableFolder, hasWorkspaceCheckout } from "./work-owner-model";
import {
  type CheckedOutWorkOwner,
  type ReadableWorkOwner,
  type UnresolvedOwnerState,
  type WorkOwner,
  WorkOwnerProvider,
  useWorkOwner,
} from "./work-owner-context";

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
    | { needs?: undefined; children: (owner: WorkOwner) => ReactNode }
    | {
        /** The views read the folder of the owner. Without it, the screen shows why. */
        needs: "folder";
        children: (owner: ReadableWorkOwner) => ReactNode;
      }
    | {
        /** The views read Git in the folder, so No project cannot show them. */
        needs: "repository";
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
        {ownerContent(props)}
      </WorkOwnerStates>
    </WorkOwnerProvider>
  );
}

const ownerContent = (props: WorkOwnerScreenProps): OwnerContent => {
  if (!props.needs) return props.children;
  const { title, skeleton } = props;
  return (owner) => {
    if (!hasReadableFolder(owner)) {
      return (
        owner.checkoutState && (
          <UnresolvedOwner title={title} skeleton={skeleton} state={owner.checkoutState} />
        )
      );
    }
    if (props.needs === "folder") return props.children(owner);
    if (hasWorkspaceCheckout(owner)) return props.children(owner);
    return (
      <>
        <Stack.Screen options={{ title }} />
        <EmptyState
          icon="folder-x"
          title="No Repository"
          message="This session works without a repository, so it has no changes to show."
        />
      </>
    );
  };
};

function UnresolvedOwner({
  title,
  skeleton,
  state,
}: Pick<WorkOwnerScreenBaseProps, "title" | "skeleton"> & {
  state: UnresolvedOwnerState;
}): ReactElement {
  return (
    <>
      {/* The actions of a view go with it, for example when its runner goes offline. */}
      <Stack.Screen options={{ title, headerRight: () => null }} />
      {state.status === "loading" ? (
        (skeleton ?? <LoadingState label={state.label} />)
      ) : state.offlineRunner ? (
        <RunnerProblem runner={state.offlineRunner} title={state.title} message={state.message} />
      ) : (
        <ErrorState
          title={state.title}
          message={state.message}
          onRetry={state.retry ?? undefined}
        />
      )}
    </>
  );
}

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
  return (
    <Screen background={background}>
      {state.status === "ready" ? (
        <BrowserOwner value={toWorkOwnerParams(state.owner.ref)}>
          {children(state.owner)}
        </BrowserOwner>
      ) : (
        <UnresolvedOwner title={title} skeleton={skeleton} state={state} />
      )}
    </Screen>
  );
}
