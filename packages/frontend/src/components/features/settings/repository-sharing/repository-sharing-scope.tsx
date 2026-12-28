import { hasRepositoryTrustSettings } from "@openducktor/frontend-core/queries/checkout-review";
import type { RepoSharedSettingsReview } from "@openducktor/contracts";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import { useSetSharedRepoTrust } from "@openducktor/frontend-core/queries/shared-repo-files";
import {
  Eye,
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
import { cn } from "@/lib/utils";
import { RepositorySharingContext } from "./repository-sharing-context";
import { TrustReviewDialog } from "./trust-review-dialog";
import type { SelectedRepositorySharing } from "./use-repository-sharing";
import { type CatalogForRuntime, useSharedSettingNames } from "./use-shared-setting-names";

type NoticeProps = {
  readonly variant: "warning" | "destructive";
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
  );
}

function TrustBanner({
  scope,
  review,
  disabled,
  onReview,
}: {
  scope: SelectedRepositorySharing["scope"];
  review: RepoSharedSettingsReview;
  disabled: boolean;
  onReview: () => void;
}): ReactElement {
  const trust = useSetSharedRepoTrust(scope);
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
  if (review.trust === "commands_changed") {
    return (
      <Notice
        variant="warning"
        icon={ShieldAlert}
        title="The repository commands changed"
        description="OpenDucktor does not run them until you review them."
        action={
          <Button type="button" size="sm" variant="warning" disabled={disabled} onClick={onReview}>
            <Eye /> Review commands
          </Button>
        }
      />
    );
  }
  const trusted = review.trust === "trusted";
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      {trusted ? (
        <ShieldCheck className="size-4 text-success-muted" />
      ) : (
        <ShieldQuestionMark className="size-4 text-muted-foreground" />
      )}
      <span className="mr-auto">
        {trusted ? "Trusted repository" : "Shared settings and workflows are off"}
      </span>
      {trusted ? (
        revoke
      ) : (
        <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={onReview}>
          <ShieldCheck /> Review and trust
        </Button>
      )}
      {trust.error && (
        <p role="alert" className="w-full text-xs text-destructive-muted">
          {errorMessage(trust.error)}
        </p>
      )}
    </div>
  );
}

export function RunnerRepositoryTrust({
  scope,
  workspaceName,
  review,
  disabled,
}: {
  workspaceName: string;
  scope: SelectedRepositorySharing["scope"];
  review: RepoSharedSettingsReview;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const names = useSharedSettingNames({ workspaceId: review.workspaceId });
  return (
    <>
      <TrustBanner
        scope={scope}
        review={review}
        disabled={disabled}
        onReview={() => setOpen(true)}
      />
      <TrustReviewDialog
        open={open}
        scope={scope}
        workspaceName={workspaceName}
        review={review}
        names={names}
        onOpenChange={setOpen}
      />
    </>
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
  if (sharing && review && hasRepositoryTrustSettings(review))
    banner = (
      <TrustBanner
        scope={sharing.scope}
        review={review}
        disabled={disabled}
        onReview={() => setReviewOpen(true)}
      />
    );
  else if (sharing?.readError) banner = <ReadError sharing={sharing} />;
  return (
    <RepositorySharingContext value={context}>
      {banner && <div className="px-4 pt-4">{banner}</div>}
      {/* The first review adds the banner and the values of the runner, so the section waits for it. */}
      <div className={cn("space-y-4", sharing?.firstRead && "invisible")}>{children}</div>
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
