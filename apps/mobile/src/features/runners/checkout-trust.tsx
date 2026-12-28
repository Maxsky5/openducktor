import type { RepoSharedSettingsReview } from "@openducktor/contracts";
import {
  checkoutReviewProblems,
  useCheckoutReviewOnOpen,
} from "@openducktor/frontend-core/queries/checkout-review";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import { useSetSharedRepoTrust } from "@openducktor/frontend-core/queries/shared-repo-files";
import { useSelectedCheckout } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import type { WorkspaceCheckoutRef } from "@openducktor/frontend-core/workspaces/workspace-runner";
import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { Button } from "@/ui/button";
import { Text } from "@/ui/text";
import { DividedCard, SettingsIconTile, SettingsRow } from "@/ui/settings-layout";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { InPlaceSheet } from "@/ui/in-place-sheet";
import { Callout } from "@/ui/callout";

export function CheckoutTrustPrompt() {
  const { selectedWorkspace } = useMobileWorkspaces();
  const choice = useRunnerSelection(selectedWorkspace);
  const scope = useSelectedCheckout(selectedWorkspace, choice);
  const { runner } = choice;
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
        action={
          <Button icon="refresh" label="Read files again" loading={refreshing} onPress={retry} />
        }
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

function SharedFiles({
  review,
  defaultExpanded,
}: {
  review: RepoSharedSettingsReview;
  defaultExpanded: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const files = review.workflows.flatMap((workflow) =>
    workflow.state === "valid"
      ? [{ title: workflow.label, path: workflow.path, text: workflow.text }]
      : [],
  );
  if (review.settings.state === "valid")
    files.unshift({
      title: ".openducktor.json",
      path: "",
      text: JSON.stringify(review.settings.values, null, 2),
    });
  if (!files.length) {
    return review.settings.state === "missing" && review.workflows.length === 0 ? (
      <Text variant="subhead" tone="secondary">
        This folder has no shared settings or workflows.
      </Text>
    ) : null;
  }
  return (
    <>
      <DividedCard>
        {files.map(({ title, path, text }) => (
          <SettingsRow
            key={path}
            title={title}
            description={path}
            leading={<SettingsIconTile icon={path ? "file-text" : "file-cog"} />}
          >
            {expanded && (
              <Text variant="monoSmall" selectable>
                {text}
              </Text>
            )}
          </SettingsRow>
        ))}
      </DividedCard>
      <Button
        fill
        variant="outline"
        label={expanded ? "Hide review" : "Review settings and commands"}
        onPress={() => setExpanded(!expanded)}
      />
    </>
  );
}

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
      <View style={styles.content}>
        <DividedCard>
          <SettingsRow
            title={name}
            leading={<SettingsIconTile icon="folder-git" />}
            detail={
              <Text variant="monoSmall" selectable tone="secondary">
                {scope.repoPath}
              </Text>
            }
          />
        </DividedCard>
        <Callout
          tone="warning"
          title={changed ? "Commands or variables changed" : "Trust only repositories you know"}
          message={`Repository commands can run on ${name}. Opening without trust disables shared settings and workflows on this runner.`}
        />
        <SharedFiles review={review} defaultExpanded={!opening} />
        {problems.map((problem) => (
          <Callout
            key={problem.path}
            title={problem.path}
            tone="destructive"
            message={`${problem.message} ${problem.nextAction}`}
          />
        ))}
        {problems.length ? (
          <Button
            icon="refresh"
            label="Read files again"
            command
            disabled={pending}
            onPress={retry}
          />
        ) : null}
        {trust.error ? (
          <Callout tone="destructive" title="Trust did not change" message={trust.error.message} />
        ) : null}
        <Button
          icon="shield-check"
          label={opening ? "Trust and open" : "Trust repository"}
          fill
          command
          disabled={pending || !!problems.length}
          loading={trust.isPending}
          onPress={() => save(true)}
        />
        {opening ? (
          <Button
            variant="outline"
            icon="folder-open"
            label="Open without trusting"
            fill
            command
            disabled={pending}
            onPress={() => save(false)}
          />
        ) : null}
      </View>
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.lg },
}));

export function CheckoutTrust(props: TrustProps) {
  const { scope, review, refreshing } = props;
  const [open, setOpen] = useState(false);
  const trust = useSetSharedRepoTrust(scope);
  const changed = review.trust === "commands_changed";
  const canRevoke = review.trust === "trusted" || changed;
  const pending = trust.isPending || refreshing;
  const showReview = () => {
    blurFocusedField();
    setOpen(true);
  };
  return (
    <>
      <SettingsRow
        title="Repository trust"
        description={
          changed
            ? "Review changed commands before running them."
            : canRevoke
              ? "Shared files are trusted."
              : "Review files to enable shared settings."
        }
        leading={
          <SettingsIconTile
            icon={changed ? "shield-alert" : canRevoke ? "shield-check" : "shield-x"}
          />
        }
        onPress={canRevoke || pending ? undefined : showReview}
        accessibilityHint="Review the shared commands, settings and workflows on this runner."
        trailing={
          canRevoke && (
            <Button
              icon="shield-x"
              label="Revoke trust"
              size="sm"
              command
              disabled={pending}
              loading={trust.isPending}
              variant="plain"
              onPress={() => trust.mutate({ kind: "revoke" })}
            />
          )
        }
      >
        {changed && (
          <Button
            icon="terminal"
            label="Review commands"
            disabled={pending}
            variant="outline"
            onPress={showReview}
          />
        )}
        {trust.error && (
          <Callout
            tone="destructive"
            title="Could not revoke trust"
            message={trust.error.message}
          />
        )}
      </SettingsRow>
      {open && <TrustSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
