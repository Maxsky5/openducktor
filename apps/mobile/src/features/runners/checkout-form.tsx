import {
  cloneRepositorySchema,
  type CloneRepository,
  type RepoGitConfig,
  type WorkspaceProviderSetupBegin,
  type RunnerSummary,
  type WorkspaceRecord,
  WORKSPACE_ID_PATTERN,
} from "@openducktor/contracts";
import { repositoryCloneUrl } from "@openducktor/core";
import { useSingleFlightMutation } from "@openducktor/frontend-core/lib/use-single-flight";
import {
  checkoutMutationKey,
  cloneDestination,
  cloneProviderOptions,
  checkoutSetupError,
  deriveWorkspaceNameFromRepoPath,
  proposeWorkspaceId,
  useAttachCheckout,
} from "@openducktor/frontend-core/workspaces/checkout-setup";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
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

const checkoutSources = [
  { value: "folder", label: "Existing folder" },
  { value: "clone", label: "Clone repository" },
] as const;

function SourceFields({
  clone,
  pending,
  draft,
  setDraft,
  existing,
  configured,
  valid,
  onChange,
}: {
  clone: boolean;
  pending: boolean;
  draft: RepositoryDraft;
  setDraft(draft: RepositoryDraft): void;
  existing: boolean;
  configured: string | undefined;
  valid: boolean;
  onChange(clone: boolean): void;
}) {
  return (
    <>
      {(!existing || configured) && (
        <SegmentedControl
          label="Repository source"
          options={checkoutSources}
          value={clone ? "clone" : "folder"}
          disabled={pending}
          onChange={(source) => onChange(source === "clone")}
        />
      )}
      {clone ? (
        existing ? (
          <Text variant="monoSmall" selectable>
            {configured}
          </Text>
        ) : (
          <>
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
            <TextField
              label="Repository URL"
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              mono
              editable={!pending}
              placeholder="git@github.com:owner/project.git"
              value={draft.url}
              onChangeText={(url) => setDraft({ ...draft, url })}
              error={!valid && draft.url ? "Use an HTTPS or SSH URL without credentials." : null}
            />
          </>
        )
      ) : null}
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
        autoCapitalize="none"
        autoCorrect={false}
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

function useWorkspaceFields(path: string) {
  const [name, setName] = useState<string | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [branch, setBranch] = useState("");
  const workspaceName = name ?? deriveWorkspaceNameFromRepoPath(path);
  const workspaceId = id ?? proposeWorkspaceId(workspaceName);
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
            autoCapitalize="none"
            autoCorrect={false}
            mono
            value={workspaceId}
            onChangeText={setId}
            editable={!pending}
            error={!validId ? "Use lowercase letters, digits and single dashes." : null}
          />
          <TextField
            label="Target branch"
            optional
            autoCapitalize="none"
            autoCorrect={false}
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

export function CheckoutForm({
  runner,
  workspace,
  git,
  onCreated,
}: {
  runner: RunnerSummary;
  workspace: WorkspaceRecord | null;
  git: RepoGitConfig | undefined;
  onCreated?: (workspaceId: string) => void;
}) {
  const confirm = useConfirm();
  const client = useQueryClient();
  const { displayName, runnerId } = runner;
  const attach = useAttachCheckout();
  const create = useSingleFlightMutation({
    mutationKey: checkoutMutationKey,
    mutationFn: (input: NewWorkspace) => createWorkspace(client, input),
    onSuccess: (record) => onCreated?.(record.workspaceId),
  });
  const pending = create.isPending || attach.isPending;
  const error = create.error ?? attach.error;
  const [draft, setDraft] = useState<RepositoryDraft>({ provider: "github", url: "" });
  const [folder, setFolder] = useState("");
  const [clone, setClone] = useState(false);
  const configured = git && repositoryCloneUrl(git);
  const repository = cloneRepositorySchema.safeParse(workspace ? configured : draft).data;
  const path = folder.trim();
  const fields = useWorkspaceFields(path);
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
    if (workspace) {
      attach.mutate({
        runnerId,
        workspaceId: workspace.workspaceId,
        source:
          source.kind === "clone"
            ? { kind: "clone", destination: source.destination }
            : { kind: "folder", repoPath: source.repoPath },
      });
    } else {
      create.mutate({
        source,
        workspaceName: fields.workspaceName.trim(),
        workspaceId: fields.workspaceId,
        branch: fields.branch.trim(),
      });
    }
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
        pending={pending}
        draft={draft}
        setDraft={setDraft}
        existing={!!workspace}
        configured={configured?.url}
        valid={!!repository}
        onChange={(value) => {
          setClone(value);
          setFolder("");
          attach.reset();
          create.reset();
        }}
      />
      <FolderField
        runner={runner}
        clone={clone}
        pending={pending}
        folder={folder}
        setFolder={(path) => {
          if (error) {
            attach.reset();
            create.reset();
          }
          setFolder(path);
        }}
        url={repository?.url}
      />
      {!workspace && <WorkspaceFields fields={fields} pending={pending} />}
      {error ? (
        <Callout
          title="Check workspace setup"
          tone="destructive"
          message={checkoutSetupError(error)}
        />
      ) : null}
      <Button
        icon={clone ? "git-fork" : "folder-open"}
        label={checkoutSubmitLabel(!!workspace, clone)}
        fill
        disabled={!canSubmit}
        command
        loading={pending}
        onPress={() => void submit()}
      />
      {workspace && !configured && (
        <Text variant="footnote" tone="secondary">
          To clone this repository, set up its Git provider in desktop or web settings.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  form: { gap: theme.space.lg },
}));
