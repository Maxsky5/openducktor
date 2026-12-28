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
import { Button } from "@/ui/button";
import { Callout } from "@/ui/callout";
import { TextField, SwitchRow } from "@/ui/fields";
import { FormBody, FormField, MenuSelect } from "@/ui/form-rows";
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
  if (existing) return clone ? "Clone and attach" : "Attach folder";
  return clone ? "Clone and create" : "Create workspace";
}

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
      <SwitchRow
        label="Clone a repository"
        value={clone}
        disabled={pending || (existing && !configured)}
        onValueChange={onChange}
      />
      {existing && !configured ? (
        <Text variant="footnote" tone="secondary">
          Configure the workspace Git provider in the desktop or web settings to clone it.
        </Text>
      ) : null}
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
        value={folder}
        onChangeText={setFolder}
        autoCapitalize="none"
        autoCorrect={false}
        mono
        editable={!pending}
        placeholder={`Full path on ${displayName}`}
      />
      <Button
        label="Browse folders"
        variant="outline"
        icon="folder-open"
        command
        disabled={pending}
        onPress={() => {
          blurFocusedField();
          setBrowse(true);
        }}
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
  const [name, setName] = useState<string | null>(null);
  const [id, setId] = useState<string | null>(null);
  const [branch, setBranch] = useState("");
  const [clone, setClone] = useState(false);
  const configured = git && repositoryCloneUrl(git);
  const repository = cloneRepositorySchema.safeParse(workspace ? configured : draft).data;
  const path = folder.trim();
  const workspaceName = (name ?? deriveWorkspaceNameFromRepoPath(path)).trim();
  const workspaceId = id ?? proposeWorkspaceId(workspaceName);
  const validId = WORKSPACE_ID_PATTERN.test(workspaceId);
  const source = checkoutSource(runnerId, path, clone, repository);
  const canSubmit = !!source && (!!workspace || (!!workspaceName && validId));
  const submit = async () => {
    if (!source || !canSubmit || pending) return;
    blurFocusedField();
    if (
      source.kind === "clone" &&
      !(await confirm({
        title: `Clone on ${displayName}?`,
        icon: "server",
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
      create.mutate({ source, workspaceName, workspaceId, branch: branch.trim() });
    }
  };
  return (
    <FormBody>
      <Text variant="headline">
        {workspace ? `Attach on ${displayName}` : `New workspace on ${displayName}`}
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
        setFolder={setFolder}
        url={repository?.url}
      />
      {workspace ? null : (
        <>
          <TextField
            label="Workspace name"
            value={name ?? workspaceName}
            onChangeText={setName}
            editable={!pending}
          />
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
      {error ? (
        <Callout
          title="Check workspace setup"
          tone="destructive"
          message={checkoutSetupError(error)}
        />
      ) : null}
      <Button
        label={checkoutSubmitLabel(!!workspace, clone)}
        disabled={!canSubmit}
        command
        loading={pending}
        onPress={() => void submit()}
      />
    </FormBody>
  );
}
