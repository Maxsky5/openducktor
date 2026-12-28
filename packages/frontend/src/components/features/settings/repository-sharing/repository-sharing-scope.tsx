import type { RepoSharedSettingsReview } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSetSharedRepoTrust } from "@openducktor/frontend-core/queries/shared-repo-files";
import {
  type LucideIcon,
  ShieldAlert,
  ShieldCheck,
  ShieldQuestionMark,
  TriangleAlert,
} from "lucide-react";
import {
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
  useMemo,
  useState,
} from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { RepositorySharingContext } from "./repository-sharing-context";
import { TrustReviewDialog } from "./trust-review-dialog";
import type { SelectedRepositorySharing } from "./use-repository-sharing";
import { type CatalogForRuntime, useSharedSettingNames } from "./use-shared-setting-names";

/** True when the checkout shares something, or its trust applies. */
const showsTrust = (review: RepoSharedSettingsReview) =>
  review.settings.state !== "missing" ||
  review.workflows.length > 0 ||
  (review.trust !== "untrusted" && review.trust !== "declined");

type NoticeProps = {
  readonly variant: "success" | "warning" | "destructive";
  readonly icon: LucideIcon;
  readonly title: string;
  readonly description: string;
  /** The button on the right, such as Review and trust. */
  readonly action: ReactNode;
  /** The error of the last trust command. */
  readonly error?: Error | null;
};

/** One banner row: the icon on the first text line, the title and its description, the button. */
function Notice({
  variant,
  icon: Icon,
  title,
  description,
  action,
  error = null,
}: NoticeProps): ReactElement {
  return (
    <div className="px-4 pt-4">
      <Alert variant={variant} role={variant === "destructive" ? "alert" : "note"}>
        <Icon aria-hidden="true" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <AlertTitle>{title}</AlertTitle>
          <AlertDescription>{description}</AlertDescription>
          {error ? (
            <p role="alert" className="text-xs text-destructive-muted">
              {errorMessage(error)}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0 self-center">{action}</div> : null}
      </Alert>
    </div>
  );
}

function TrustBanner({
  sharing,
  review,
  disabled,
  onReview,
}: {
  sharing: SelectedRepositorySharing;
  review: RepoSharedSettingsReview;
  disabled: boolean;
  onReview: () => void;
}): ReactElement | null {
  const trust = useSetSharedRepoTrust(sharing.scope);
  const revoke = (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={disabled || trust.isPending}
      onClick={() => trust.mutate({ kind: "revoke" })}
    >
      Revoke trust
    </Button>
  );
  if (review.settings.state === "invalid" || review.settings.state === "unreadable") {
    const { problem } = review.settings;
    return (
      <Notice
        variant="destructive"
        icon={TriangleAlert}
        title={problem.message}
        description={problem.nextAction}
        action={review.trust === "untrusted" || review.trust === "declined" ? null : revoke}
        error={trust.error}
      />
    );
  }
  if (!showsTrust(review)) return null;
  if (review.trust === "trusted")
    return (
      <Notice
        variant="success"
        icon={ShieldCheck}
        title="Trusted repository"
        description="OpenDucktor uses the settings and workflows saved in this repository."
        action={revoke}
        error={trust.error}
      />
    );
  const changed = review.trust === "commands_changed";
  return (
    <Notice
      variant="warning"
      icon={changed ? ShieldAlert : ShieldQuestionMark}
      title={changed ? "The repository commands changed" : "Review the settings of this repository"}
      description={
        changed
          ? "OpenDucktor does not run them until you review them."
          : "This repository has shared settings and commands. OpenDucktor uses them after you trust the repository."
      }
      action={
        <Button type="button" size="sm" variant="warning" disabled={disabled} onClick={onReview}>
          {changed ? "Review commands" : "Review and trust"}
        </Button>
      }
    />
  );
}

function ReadError({ sharing }: { sharing: SelectedRepositorySharing }): ReactElement {
  return (
    <Notice
      variant="destructive"
      icon={TriangleAlert}
      title="OpenDucktor could not read the shared files"
      description={errorMessage(sharing.readError)}
      action={
        <Button type="button" size="sm" variant="outline" onClick={sharing.retry}>
          Try again
        </Button>
      }
    />
  );
}

/**
 * The sharing of the selected repository for the repository sections: the trust banner above them,
 * the sharing controls in them, and the trust review.
 */
export function RepositorySharingScope({
  sharing,
  disabled,
  getCatalogForRuntime,
  children,
}: PropsWithChildren<{
  sharing: SelectedRepositorySharing | null;
  disabled: boolean;
  /** The runtime catalogs of Settings, for the model names of the shared settings. */
  getCatalogForRuntime: CatalogForRuntime;
}>): ReactElement {
  const [reviewOpen, setReviewOpen] = useState(false);
  const names = useSharedSettingNames({
    workspaceId: sharing?.scope.workspaceId,
    getCatalogForRuntime,
  });
  const context = useMemo(
    () =>
      sharing ? { sharing, disabled, names, openTrustReview: () => setReviewOpen(true) } : null,
    [sharing, disabled, names],
  );
  const review = sharing?.review;
  let banner: ReactElement | null = null;
  if (sharing && review)
    banner = (
      <TrustBanner
        sharing={sharing}
        review={review}
        disabled={disabled}
        onReview={() => setReviewOpen(true)}
      />
    );
  else if (sharing?.readError) banner = <ReadError sharing={sharing} />;
  return (
    <RepositorySharingContext value={context}>
      {banner}
      {children}
      {sharing && review ? (
        <TrustReviewDialog
          open={reviewOpen}
          scope={sharing.scope}
          workspaceName={sharing.workspaceName}
          review={review}
          names={names}
          onOpenChange={setReviewOpen}
        />
      ) : null}
    </RepositorySharingContext>
  );
}
