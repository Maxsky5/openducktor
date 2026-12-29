import type { RepoSharedSettingsReview, RunnerSummary } from "@openducktor/contracts";
import {
  checkoutReviewProblems,
  useCheckoutReviewOnOpen,
} from "@openducktor/frontend-core/queries/checkout-review";
import { useRunnerName } from "@openducktor/frontend-core/queries/runners";
import { useSetSharedRepoTrust } from "@openducktor/frontend-core/queries/shared-repo-files";
import { useCheckoutToReview } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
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
import { SheetActions } from "./editor-sheet";
import { RunnerIcon } from "./runner-field";

export function CheckoutTrustPrompt() {
  const { selectedWorkspace } = useMobileWorkspaces();
  const { scope, runner } = useCheckoutToReview(selectedWorkspace);
  return scope && runner ? (
    <ReadOnOpen
      key={JSON.stringify([scope.workspaceId, scope.runnerId, scope.repoPath])}
      scope={scope}
      runner={runner}
    />
  ) : null;
}

function ReadOnOpen({ scope, runner }: Pick<TrustProps, "scope" | "runner">) {
  const { review, error, refreshing, retry, dismiss } = useCheckoutReviewOnOpen(scope);
  if (error)
    return (
      <ReviewError
        key={error.message}
        runner={runner}
        message={error.message}
        refreshing={refreshing}
        retry={retry}
      />
    );
  return review ? (
    <TrustSheet
      scope={scope}
      runner={runner}
      review={review}
      refreshing={refreshing}
      retry={retry}
      opening
      onClose={dismiss}
    />
  ) : null;
}

function ReviewError({
  runner,
  message,
  refreshing,
  retry,
}: Pick<TrustProps, "runner" | "refreshing" | "retry"> & { message: string }) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <InPlaceSheet
      visible
      separateIOSWindow
      title="Shared files unavailable"
      onClose={() => setDismissed(true)}
    >
      <Callout
        tone="destructive"
        title={runner.displayName}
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
  runner: RunnerSummary;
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
        icon={expanded ? "eye-off" : "eye"}
        label={expanded ? "Hide the files" : "Review settings and commands"}
        onPress={() => setExpanded(!expanded)}
      />
    </>
  );
}

function TrustSheet({
  scope,
  runner,
  review,
  onClose,
  opening = false,
  refreshing,
  retry,
}: TrustProps & { onClose: () => void; opening?: boolean }) {
  const trust = useSetSharedRepoTrust(scope);
  const runnerName = useRunnerName(runner);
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
      separateIOSWindow={opening}
      title={changed ? "Review commands" : "Do you trust this repository?"}
      dismissible={!pending}
      closeControl={opening}
      onClose={onClose}
      footer={
        opening ? (
          <View style={styles.actions}>
            <Button
              variant="outline"
              icon="folder-open"
              label="Open without trusting"
              size="lg"
              fill
              command
              disabled={pending}
              onPress={() => save(false)}
            />
            <Button
              icon="shield-check"
              label="Trust and open"
              size="lg"
              fill
              command
              disabled={pending || !!problems.length}
              loading={trust.isPending}
              onPress={() => save(true)}
            />
          </View>
        ) : (
          <SheetActions
            label="Trust repository"
            icon="shield-check"
            pending={trust.isPending}
            onSubmit={pending || problems.length ? null : () => save(true)}
            onCancel={onClose}
          />
        )
      }
    >
      <View style={styles.content}>
        <DividedCard>
          <SettingsRow
            title={runnerName ?? "Repository folder"}
            leading={
              <SettingsIconTile>
                <RunnerIcon status={runner.status} size={18} />
              </SettingsIconTile>
            }
            detail={
              <Text variant="monoSmall" selectable tone="tertiary">
                {scope.repoPath}
              </Text>
            }
          />
        </DividedCard>
        <Callout
          tone="warning"
          title={changed ? "Commands or variables changed" : "Trust only repositories you know"}
          message={`Repository commands can run on ${runnerName ?? "the host computer"}. Without trust, the shared settings and workflows stay off.`}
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
      </View>
    </InPlaceSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  content: { gap: theme.space.lg },
  actions: { flex: 1, gap: theme.space.sm },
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
              variant="outline"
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
