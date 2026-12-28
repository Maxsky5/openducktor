import type { RepoSharedSettingsReview } from "@openducktor/contracts";
import {
  checkoutReviewProblems,
  useCheckoutReviewOnOpen,
} from "@openducktor/frontend-core/queries/checkout-review";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { useSetSharedRepoTrust } from "@openducktor/frontend-core/queries/shared-repo-files";
import { useWorkspaceCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { FormBody } from "@/ui/form-rows";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Callout } from "@/ui/callout";

export function CheckoutTrustPrompt() {
  const { selectedWorkspace } = useMobileWorkspaces();
  const { runner } = useRunnerSelection(selectedWorkspace);
  const scope = useWorkspaceCheckout(selectedWorkspace);
  return scope && runner ? (
    <ReadOnOpen
      key={JSON.stringify([scope.workspaceId, scope.runnerId, scope.repoPath])}
      scope={scope}
      name={runner.displayName}
    />
  ) : null;
}

function ReadOnOpen({ scope, name }: { scope: WorkspaceCheckoutRef; name: string }) {
  const { review, error, refreshing, retry, dismiss } = useCheckoutReviewOnOpen(scope);
  if (error)
    return (
      <ReviewError
        key={error.message}
        name={name}
        message={error.message}
        refreshing={refreshing}
        retry={retry}
      />
    );
  return review ? (
    <TrustSheet
      scope={scope}
      name={name}
      review={review}
      refreshing={refreshing}
      retry={retry}
      opening
      onClose={dismiss}
    />
  ) : null;
}

function ReviewError({
  name,
  message,
  refreshing,
  retry,
}: Pick<TrustProps, "name" | "refreshing" | "retry"> & { message: string }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <InPlaceSheet visible title="Shared files unavailable" onClose={() => setDismissed(true)}>
      <Callout
        tone="destructive"
        title={name}
        message={message}
        action={<Button label="Read files again" loading={refreshing} onPress={retry} />}
      />
    </InPlaceSheet>
  );
}

type TrustProps = {
  scope: WorkspaceCheckoutRef;
  name: string;
  review: RepoSharedSettingsReview;
  refreshing: boolean;
  retry: () => void;
};

function TrustSheet({
  scope,
  name,
  review,
  onClose,
  opening = false,
  refreshing,
  retry,
}: TrustProps & { onClose: () => void; opening?: boolean }) {
  const trust = useSetSharedRepoTrust(scope);
  const [expanded, setExpanded] = useState(!opening);
  const changed = review.trust === "commands_changed";
  const problems = checkoutReviewProblems(review);
  const pending = trust.isPending || refreshing;
  const save = (grant: boolean) =>
    trust.mutate(
      grant
        ? {
            kind: "trust",
            reviewRevision: review.reviewRevision,
            commandsDigest: review.commands.digest,
          }
        : { kind: "decline" },
      { onSuccess: onClose },
    );
  return (
    <InPlaceSheet
      visible
      title={changed ? "Review commands" : "Do you trust this repository?"}
      dismissible={!pending}
      onClose={onClose}
    >
      <FormBody>
        <Text variant="headline">{name}</Text>
        <Text variant="monoSmall" selectable>
          {scope.repoPath}
        </Text>
        <Callout
          tone="warning"
          title={changed ? "Commands or variables changed" : "Trust only repositories you know"}
          message={`Repository commands can run on ${name}. Opening without trust disables shared settings and workflows on this runner.`}
        />
        {review.settings.state !== "missing" ? (
          <Text variant="monoSmall" selectable>
            .openducktor.json
          </Text>
        ) : null}
        {review.workflows.map((workflow) => (
          <Text variant="monoSmall" selectable key={workflow.path}>
            {workflow.path}
          </Text>
        ))}
        {problems.map((problem) => (
          <Callout
            key={problem.path}
            title={problem.path}
            tone="destructive"
            message={`${problem.message} ${problem.nextAction}`}
          />
        ))}
        {problems.length ? (
          <Button label="Read files again" command disabled={pending} onPress={retry} />
        ) : null}
        <Button
          variant="outline"
          label={expanded ? "Hide review" : "Review settings and commands"}
          onPress={() => setExpanded(!expanded)}
        />
        {expanded ? (
          <>
            {review.settings.state === "valid" ? (
              <Text variant="monoSmall" selectable>
                {JSON.stringify(review.settings.values, null, 2)}
              </Text>
            ) : null}
            {review.workflows.map((workflow) =>
              workflow.state === "valid" ? (
                <FormBody key={workflow.path}>
                  <Text variant="headline">{workflow.label}</Text>
                  <Text variant="monoSmall" selectable>
                    {workflow.text}
                  </Text>
                </FormBody>
              ) : null,
            )}
          </>
        ) : null}
        {trust.error ? (
          <Callout tone="destructive" title="Trust did not change" message={trust.error.message} />
        ) : null}
        <Button
          label={opening ? "Trust and open" : "Trust repository"}
          command
          disabled={pending || !!problems.length}
          loading={trust.isPending}
          onPress={() => save(true)}
        />
        {opening ? (
          <Button
            variant="outline"
            label="Open without trusting"
            command
            disabled={pending}
            onPress={() => save(false)}
          />
        ) : null}
      </FormBody>
    </InPlaceSheet>
  );
}

export function CheckoutTrust(props: TrustProps) {
  const { scope, review, refreshing } = props;
  const [open, setOpen] = useState(false);
  const trust = useSetSharedRepoTrust(scope);
  const canRevoke = review.trust === "trusted" || review.trust === "commands_changed";
  const pending = trust.isPending || refreshing;
  return (
    <>
      <Text>
        {canRevoke
          ? review.trust === "trusted"
            ? "Trusted"
            : "Review changed commands before running them."
          : "Shared settings and workflows are off."}
      </Text>
      {trust.error ? (
        <Callout tone="destructive" title="Could not revoke trust" message={trust.error.message} />
      ) : null}
      {review.trust !== "trusted" ? (
        <Button
          label="Review and trust"
          disabled={pending}
          variant="outline"
          onPress={() => setOpen(true)}
        />
      ) : null}
      {canRevoke ? (
        <Button
          label="Revoke trust"
          command
          disabled={pending}
          loading={trust.isPending}
          variant="outline"
          onPress={() => trust.mutate({ kind: "revoke" })}
        />
      ) : null}
      {open ? <TrustSheet {...props} onClose={() => setOpen(false)} /> : null}
    </>
  );
}
