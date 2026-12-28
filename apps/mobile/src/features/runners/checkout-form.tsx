import {
  cloneRepositorySchema,
  type CloneProtocol,
  type CloneRepository,
  type RepoGitConfig,
  type WorkspaceProviderSetupBegin,
  type RunnerSummary,
  type WorkspaceCatalog,
  type WorkspaceRecord,
  WORKSPACE_ID_PATTERN,
} from "@openducktor/contracts";
import { cloneProtocolOf, repositoryCloneUrls } from "@openducktor/core";
import { useSingleFlightMutation } from "@openducktor/frontend-core/lib/use-single-flight";
import {
  checkoutMutationKey,
  cloneDestination,
  cloneProviderOptions,
  checkoutSetupError,
  deriveWorkspaceNameFromRepoPath,
  proposeWorkspaceId,
  providerForUrl,
  uniquifyWorkspaceId,
  useAttachCheckout,
  useCancelClone,
  useCloneAddress,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { workspaceCatalogQueryOptions } from "@openducktor/frontend-core/queries/workspace";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ComponentProps, useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useMobileWorkspaces } from "@/composition/workspace-selection";
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { SegmentedControl, TextField } from "@/ui/fields";
import { FormField, MenuSelect } from "@/ui/form-rows";
import { Text } from "@/ui/text";
import { useConfirm } from "@/ui/confirm-dialog";
import { blurFocusedField } from "@/ui/keyboard-dismiss";
import { RunnerFolderPicker } from "./runner-folder-picker";
import { createWorkspace, type NewWorkspace } from "./create-workspace";

type RepositoryDraft = { provider: string; url: string };

function checkoutSource(
  runnerId: string,
  path: string,
  clone: boolean,
  repository: CloneRepository | undefined,
): WorkspaceProviderSetupBegin | null {
  if (!path) return null;
  if (!clone) return { kind: "folder", runnerId, repoPath: path };
  return repository ? { kind: "clone", runnerId, destination: path, repository } : null;
}

function checkoutSubmitLabel(existing: boolean, clone: boolean) {
  if (existing) return clone ? "Clone repository" : "Use this folder";
  return clone ? "Clone and create" : "Create workspace";
}

const cloneProtocols = [
  { value: "https", label: "HTTPS" },
  { value: "ssh", label: "SSH" },
] as const;

const checkoutSources = [
  { value: "folder", label: "Existing folder" },
  { value: "clone", label: "Clone repository" },
] as const;

function RepositoryFields({
  draft,
  setDraft,
  valid,
  pending,
}: {
  draft: RepositoryDraft;
  setDraft(draft: RepositoryDraft): void;
  valid: boolean;
  pending: boolean;
}) {
  return (
    <>
      <TextField
        label="Repository URL"
        autoComplete="off"
        mono
        editable={!pending}
        placeholder="git@github.com:owner/project.git"
        value={draft.url}
        onChangeText={(url) => setDraft({ ...draft, url })}
        error={!valid && draft.url ? "Use an HTTPS or SSH URL without credentials." : null}
      />
      {valid && !providerForUrl(draft.url) ? (
        <FormField label="Git provider">
          <MenuSelect
            title="Git provider"
            selected={draft.provider}
            choices={cloneProviderOptions}
            disabled={pending}
            placeholder="Choose a provider"
            onSelect={(provider) => setDraft({ ...draft, provider })}
          />
        </FormField>
      ) : null}
    </>
  );
}

function SourceFields({
  clone,
  configured,
  protocol,
  existing,
  onChange,
  onProtocolChange,
  ...repository
}: ComponentProps<typeof RepositoryFields> & {
  clone: boolean;
  /** An existing workspace clones only its configured repository. */
  configured: string | undefined;
  /** Undefined when the configured repository has only one address. */
  protocol: CloneProtocol | undefined;
  existing: boolean;
  onChange(clone: boolean): void;
  onProtocolChange(protocol: CloneProtocol): void;
}) {
  return (
    <>
      {(!existing || configured) && (
        <SegmentedControl
          label="Repository source"
          options={checkoutSources}
          value={clone ? "clone" : "folder"}
          disabled={repository.pending}
          onChange={(source) => onChange(source === "clone")}
        />
      )}
      {clone && protocol && (
        <SegmentedControl
          label="Clone protocol"
          options={cloneProtocols}
          value={protocol}
          disabled={repository.pending}
          onChange={onProtocolChange}
        />
      )}
      {clone && existing && (
        <Text variant="monoSmall" selectable>
          {configured}
        </Text>
      )}
      {clone && !existing && <RepositoryFields {...repository} />}
    </>
  );
}

function FolderField({
  runner,
  clone,
  pending,
  folder,
  setFolder,
  url,
}: {
  runner: RunnerSummary;
  clone: boolean;
  pending: boolean;
  folder: string;
  setFolder(path: string): void;
  url: string | undefined;
}) {
  const { displayName, runnerId } = runner;
  const [browse, setBrowse] = useState(false);
  return (
    <>
      <TextField
        label={clone ? "New destination folder" : "Repository folder"}
        labelAction={
          <Button
            label="Browse"
            accessibilityLabel={`Browse folders on ${displayName}`}
            size="sm"
            variant="plain"
            icon="folder-open"
            command
            disabled={pending}
            onPress={() => {
              blurFocusedField();
              setBrowse(true);
            }}
          />
        }
        value={folder}
        onChangeText={setFolder}
        multiline
        scrollEnabled={false}
        submitBehavior="blurAndSubmit"
        returnKeyType="done"
        mono
        editable={!pending}
        placeholder="Full folder path"
      />
      <RunnerFolderPicker
        visible={browse}
        runnerId={runnerId}
        name={displayName}
        clone={clone}
        onClose={() => setBrowse(false)}
        onSelect={(parent) => {
          setFolder(clone ? cloneDestination(parent, url) : parent);
          setBrowse(false);
        }}
      />
    </>
  );
}

const workspaceIds = ({ openWorkspaces, closedWorkspaces }: WorkspaceCatalog) =>
  new Set([...openWorkspaces, ...closedWorkspaces].map((row) => row.workspaceId));

function useWorkspaceFields(path: string, enabled: boolean) {
  const { data: existingIds } = useQuery({
    ...workspaceCatalogQueryOptions(),
    enabled,
    select: workspaceIds,
  });
  const [name, setName] = useState<string | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [branch, setBranch] = useState("");
  const workspaceName = name ?? deriveWorkspaceNameFromRepoPath(path);
  const workspaceId =
    id ?? uniquifyWorkspaceId(proposeWorkspaceId(workspaceName), existingIds ?? new Set());
  const validId = WORKSPACE_ID_PATTERN.test(workspaceId);
  return { workspaceName, workspaceId, validId, branch, setName, setId, setBranch };
}

function WorkspaceFields({
  fields,
  pending,
}: {
  fields: ReturnType<typeof useWorkspaceFields>;
  pending: boolean;
}) {
  const { workspaceName, workspaceId, validId, branch, setName, setId, setBranch } = fields;
  const [expanded, setExpanded] = useState(false);
  const show = expanded || !validId;
  return (
    <>
      <TextField
        label="Workspace name"
        value={workspaceName}
        onChangeText={setName}
        editable={!pending}
      />
      <Button
        label="Advanced"
        accessibilityLabel={
          show ? "Hide workspace ID and target branch" : "Show workspace ID and target branch"
        }
        trailingIcon={show ? "chevron-up" : "chevron-down"}
        size="sm"
        variant="plain"
        disabled={pending || !validId}
        onPress={() => {
          blurFocusedField();
          setExpanded(!show);
        }}
      />
      {show && (
        <>
          <TextField
            label="Workspace ID"
            mono
            value={workspaceId}
            onChangeText={setId}
            editable={!pending}
            error={!validId ? "Use lowercase letters, digits and single dashes." : null}
          />
          <TextField
            label="Target branch"
            optional
            mono
            value={branch}
            onChangeText={setBranch}
            editable={!pending}
            hint="Leave blank to use the Git default branch."
          />
        </>
      )}
    </>
  );
}

function CancelClone({
  cancellation: { available, cancelling },
  onPress,
}: {
  cancellation: ReturnType<typeof useCancelClone>;
  onPress(): void;
}) {
  if (!available) return null;
  return (
    <Button
      icon="x"
      label="Cancel clone"
      variant="outline"
      fill
      command
      loading={cancelling}
      onPress={onPress}
    />
  );
}

/** The repository to clone: the typed one, or the configured one of an existing workspace. */
function useRepository(workspace: WorkspaceRecord | undefined, git: RepoGitConfig | undefined) {
  const [draft, setDraft] = useState<RepositoryDraft>({ provider: "github", url: "" });
  const urls = workspace && git ? repositoryCloneUrls(git) : null;
  const { url, protocol, setProtocol } = useCloneAddress(urls);
  const typed = { ...draft, provider: providerForUrl(draft.url) ?? draft.provider };
  return {
    draft,
    setDraft,
    repository: cloneRepositorySchema.safeParse(
      workspace ? { provider: urls?.provider, url } : typed,
    ).data,
    configured: url || undefined,
    /** Why an existing workspace has no repository to clone. */
    missing:
      workspace && !url
        ? urls
          ? "OpenDucktor does not know an HTTPS or SSH address of this repository. Clone it on the runner, then open its folder."
          : "To clone this repository, set up its Git provider in desktop or web settings."
        : null,
    protocol,
    setProtocol,
  };
}

/** The commands of the form: attach a folder or a clone, or create a workspace from one. */
function useCheckoutSetup({
  runnerId,
  workspace,
  onCloned,
  onCreated,
}: {
  runnerId: string;
  workspace: WorkspaceRecord | undefined;
  onCloned(repoPath: string): void;
  onCreated: ((workspaceId: string) => void) | undefined;
}) {
  const confirm = useConfirm();
  const client = useQueryClient();
  const { selectWorkspace } = useMobileWorkspaces();
  const cancellation = useCancelClone();
  const attach = useAttachCheckout();
  const create = useSingleFlightMutation({
    mutationKey: checkoutMutationKey,
    mutationFn: (input: NewWorkspace) => createWorkspace(client, input, { confirm, onCloned }),
    onSuccess: ({ workspaceId }) => {
      selectWorkspace(workspaceId);
      onCreated?.(workspaceId);
    },
  });
  const { isPending, error, reset } = workspace ? attach : create;
  const onError = async () => {
    if (await cancellation.wasCancelled()) reset();
  };
  return {
    pending: isPending,
    error: error ? checkoutSetupError(error) : cancellation.error,
    reset,
    cancellation,
    start: (input: NewWorkspace) => {
      cancellation.reset();
      if (!workspace) return create.mutate(input, { onError });
      const { source } = input;
      attach.mutate(
        {
          runnerId,
          workspaceId: workspace.workspaceId,
          source:
            source.kind === "clone"
              ? {
                  kind: "clone",
                  destination: source.destination,
                  protocol: cloneProtocolOf(source.repository.url),
                }
              : { kind: "folder", repoPath: source.repoPath },
        },
        { onError },
      );
    },
  };
}

export function CheckoutForm({
  runner,
  workspace,
  git,
  onCreated,
}: {
  runner: RunnerSummary;
  /** The workspace that gets a folder on this runner. Without it, the form creates one. */
  workspace?: WorkspaceRecord;
  git?: RepoGitConfig | undefined;
  onCreated?: (workspaceId: string) => void;
}) {
  const confirm = useConfirm();
  const { displayName, runnerId } = runner;
  const [folder, setFolder] = useState("");
  const [clone, setClone] = useState(false);
  const setup = useCheckoutSetup({
    runnerId,
    workspace,
    onCreated,
    onCloned: (repoPath) => {
      setClone(false);
      setFolder(repoPath);
    },
  });
  const { pending, error, cancellation } = setup;
  const { draft, setDraft, repository, configured, missing, protocol, setProtocol } = useRepository(
    workspace,
    git,
  );
  const path = folder.trim();
  const fields = useWorkspaceFields(path, !workspace);
  const source = checkoutSource(runnerId, path, clone, repository);
  const canSubmit = !!source && (!!workspace || (!!fields.workspaceName.trim() && fields.validId));
  const submit = async () => {
    if (!canSubmit || pending) return;
    blurFocusedField();
    if (
      source.kind === "clone" &&
      !(await confirm({
        title: `Clone on ${displayName}?`,
        icon: "folder-git",
        confirmLabel: "Clone repository",
        message: `Use Git credentials on ${displayName} to clone ${source.repository.url} into ${source.destination}.`,
      }))
    )
      return;
    setup.start({
      source,
      workspaceName: fields.workspaceName.trim(),
      workspaceId: fields.workspaceId,
      branch: fields.branch.trim(),
    });
  };
  return (
    <View style={styles.form}>
      <Text variant="subhead" tone="secondary">
        {workspace
          ? `Choose a Git repository on ${displayName}.`
          : `Open a Git repository on ${displayName}.`}
      </Text>
      <SourceFields
        clone={clone}
        configured={configured}
        protocol={protocol}
        onProtocolChange={(value) => {
          setProtocol(value);
          setup.reset();
        }}
        existing={!!workspace}
        draft={draft}
        setDraft={setDraft}
        valid={!!repository}
        pending={pending}
        onChange={(value) => {
          setClone(value);
          setFolder("");
          setup.reset();
        }}
      />
      <FolderField
        runner={runner}
        clone={clone}
        pending={pending}
        folder={folder}
        setFolder={(path) => {
          if (error) setup.reset();
          setFolder(path);
        }}
        url={repository?.url}
      />
      {!workspace && <WorkspaceFields fields={fields} pending={pending} />}
      {error ? <Callout title="Check workspace setup" tone="destructive" message={error} /> : null}
      <Button
        icon={clone ? "git-fork" : "folder-open"}
        label={checkoutSubmitLabel(!!workspace, clone)}
        fill
        disabled={!canSubmit}
        command
        loading={pending}
        onPress={() => void submit()}
      />
      {pending && clone && (
        <CancelClone
          cancellation={cancellation}
          onPress={() => cancellation.cancel({ runnerId, destination: path })}
        />
      )}
      {missing && (
        <Text variant="footnote" tone="secondary">
          {missing}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: { gap: theme.space.lg },
}));
