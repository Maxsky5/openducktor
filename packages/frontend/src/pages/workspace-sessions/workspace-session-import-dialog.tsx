import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { useRunnerSelection } from "@openducktor/frontend-core/queries/runners";
import type { RunnerScope } from "@openducktor/frontend-core/connection/runner-selection";
import {
  type WorkspaceSessionExternalListInput,
  type WorkspaceSessionImportInput,
  type RuntimeKind,
  type RuntimeProfileId,
  WorkspaceSession,
  WorkspaceSessionExternal,
} from "@openducktor/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageSquare, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import {
  formatRuntimeProfileLabel,
  resolveKnownRuntimeProfiles,
} from "@openducktor/frontend-core/lib/runtime-profile-labels";
import { useRuntimeAvailabilityContext } from "@openducktor/frontend-core/app-state/app-state-contexts";
import { useHostRuntimeProfiles } from "@openducktor/frontend-core/sessions/session-contexts";
import { updateWorkspaceSessionQueries } from "@openducktor/frontend-core/queries/workspace-sessions";
import { workspaceSessionExternalQueryOptions } from "@openducktor/frontend-core/queries/workspace-session-import";
import { useMountedRef } from "@openducktor/frontend-core/lib/use-mounted-ref";
import { WorkspaceSessionImportSearch } from "./workspace-session-import-search";
import { WorkspaceSessionImportResults } from "./workspace-session-import-results";
import { useHostClient } from "@openducktor/frontend-core/connection/client-connection-react";

type Props = {
  workspace: RunnerScope;
  onClose: () => void;
  onImported: (session: WorkspaceSession) => void;
  onCloseAutoFocus?: (event: Event) => void;
};

type ImportRuntimeOption = {
  value: RuntimeProfileId;
  runtimeKind: RuntimeKind;
  runtimeProfileId: RuntimeProfileId;
  label: string;
  description: string;
};

export function WorkspaceSessionImportDialog(props: Props) {
  const choice = useRunnerSelection(props.workspace);
  const { runnerId } = choice;
  const runtime = useRuntimeAvailabilityContext(runnerId);
  const hostProfiles = useHostRuntimeProfiles(runnerId);
  const [selectedProfileId, setSelectedProfileId] = useState<RuntimeProfileId | null>(null);
  const [pending, setPending] = useState(false);

  const importOptions = useMemo<ImportRuntimeOption[]>(() => {
    const knownProfiles = resolveKnownRuntimeProfiles(hostProfiles, runtime.allRuntimeDefinitions);
    const availableKinds = new Set(runtime.availableRuntimeDefinitions.map((entry) => entry.kind));
    const definitionsByKind = new Map(
      runtime.allRuntimeDefinitions.map((definition) => [definition.kind, definition]),
    );
    return knownProfiles.map((entry) => {
      const definition = definitionsByKind.get(entry.runtimeKind)!;
      const formatted = formatRuntimeProfileLabel({
        runtimeKind: entry.runtimeKind,
        runtimeProfileId: entry.id,
        profiles: knownProfiles,
        descriptorLabel: definition.label,
      });
      const enabled = entry.status
        ? entry.status.state !== "disabled"
        : availableKinds.has(entry.runtimeKind);
      return {
        value: entry.id,
        runtimeKind: entry.runtimeKind,
        runtimeProfileId: entry.id,
        label: formatted.label,
        description: enabled
          ? ""
          : entry.status
            ? "Enable this runtime profile in Settings, then Agent runtimes, if unavailable."
            : "Install and enable this runtime in Settings if unavailable.",
      };
    });
  }, [hostProfiles, runtime.allRuntimeDefinitions, runtime.availableRuntimeDefinitions]);

  const selectedOption =
    choice.ready && selectedProfileId
      ? (importOptions.find((option) => option.value === selectedProfileId) ?? null)
      : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) props.onClose();
      }}
    >
      <DialogContent
        onCloseAutoFocus={props.onCloseAutoFocus}
        className={`my-0 gap-0 p-0 sm:max-w-3xl ${selectedOption ? "h-[min(48rem,calc(100dvh-2rem))]" : ""}`}
        closeDisabled={pending}
        onEscapeKeyDown={(event) => {
          if (pending) event.preventDefault();
        }}
        onInteractOutside={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <DialogHeader className="border-b border-border px-6 py-4 pr-14">
          <DialogTitle>Import session</DialogTitle>
          <DialogDescription>
            Continue an existing conversation from this repository or one of its worktrees.
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="flex flex-col gap-5 overflow-hidden px-6 py-4">
          <RunnerPicker
            choice={choice}
            disabled={pending}
            onSelect={(id) => {
              setSelectedProfileId(null);
              choice.select(id);
            }}
          />
          <div className="grid shrink-0 gap-2.5">
            <Label id="session-import-runtime">Runtime</Label>
            <Combobox
              value={selectedOption?.value ?? ""}
              onValueChange={(value) => setSelectedProfileId(value || null)}
              disabled={!choice.ready || pending || runtime.isLoadingRuntimeDefinitions}
              triggerAriaLabelledBy="session-import-runtime"
              placeholder="Choose a runtime"
              searchable={false}
              options={importOptions.map((option) => ({
                value: option.value,
                label: option.label,
                icon: <AgentRuntimeIcon runtimeKind={option.runtimeKind} />,
                description: option.description,
              }))}
            />
          </div>
          {runtime.runtimeDefinitionsError && (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(runtime.runtimeDefinitionsError)}
            </p>
          )}
          {selectedOption && runnerId && (
            <RuntimeSessionResults
              key={JSON.stringify([runnerId, selectedOption.runtimeProfileId])}
              runnerId={runnerId}
              {...props}
              runtimeKind={selectedOption.runtimeKind}
              runtimeProfileId={selectedOption.runtimeProfileId}
              setPending={setPending}
            />
          )}
        </DialogBody>
        <DialogFooter className="mt-0 border-t border-border px-6 py-4">
          <Button variant="outline" disabled={pending} onClick={props.onClose}>
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function RuntimeSessionResults({
  workspace: { workspaceId },
  runnerId,
  runtimeKind,
  runtimeProfileId,
  onClose,
  onImported,
  setPending,
}: Props & {
  runnerId: string;
  runtimeKind: RuntimeKind;
  runtimeProfileId: RuntimeProfileId;
  setPending: (pending: boolean) => void;
}) {
  const host = useHostClient();
  const [catalogRequestId, setCatalogRequestId] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [cursors, setCursors] = useState<Array<string | undefined>>([undefined]);
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<WorkspaceSessionExternal | null>(null);
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const submitting = useRef(false);
  const mounted = useMountedRef();
  const queryClient = useQueryClient();
  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedSearch(search), 250);
    return () => window.clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    const requestId = crypto.randomUUID();
    setCatalogRequestId(requestId);
    return () => {
      void host
        .workspaceSessionExternalRelease({ workspaceId, runnerId, catalogRequestId: requestId })
        .catch((error) => {
          setReleaseError(errorMessage(error));
        });
    };
  }, [host, workspaceId, runnerId, attempt]);
  const cursor = cursors[page];
  let queryInput: WorkspaceSessionExternalListInput | null = null;
  if (catalogRequestId) {
    queryInput = {
      workspaceId,
      runnerId,
      runtimeKind,
      catalogRequestId,
      search: debouncedSearch,
      pageSize: 50,
    };
    if (runtimeProfileId !== runtimeKind) {
      queryInput.runtimeProfileId = runtimeProfileId;
    }
    if (cursor) {
      queryInput.cursor = cursor;
    }
  }
  const result = useQuery({
    ...workspaceSessionExternalQueryOptions(queryInput),
    enabled: search === debouncedSearch,
  });
  const mutation = useMutation({
    mutationFn: async (session: WorkspaceSessionExternal) => {
      if (catalogRequestId === null) {
        throw new Error("The session list is not loaded. Reload the list, then import again.");
      }
      // The host rejects a catalog that a runtime restart made stale.
      const importInput: WorkspaceSessionImportInput = {
        workspaceId,
        runnerId,
        catalogRequestId,
        runtimeKind,
        externalSessionId: session.externalSessionId,
        workingDirectory: session.workingDirectory,
      };
      if (runtimeProfileId !== runtimeKind) {
        importInput.runtimeProfileId = runtimeProfileId;
      }
      return host.workspaceSessionImport(importInput);
    },
    onSuccess: (saved) => {
      updateWorkspaceSessionQueries(queryClient, workspaceId, saved.session);
      if (mounted.current && !saved.openError) {
        onImported(saved.session);
        onClose();
      }
    },
    onSettled: () => {
      submitting.current = false;
      if (mounted.current) setPending(false);
    },
  });
  const pending = mutation.isPending;
  const lookupPending = search !== debouncedSearch || result.isPending || result.isFetching;
  const rows = !lookupPending && !result.isError ? result.data?.sessions : undefined;
  const submit = (session: WorkspaceSessionExternal) => {
    if (submitting.current) return;
    submitting.current = true;
    setSelected(session);
    setPending(true);
    mutation.mutate(session);
  };
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-border">
        <WorkspaceSessionImportSearch
          search={search}
          pending={pending}
          loading={lookupPending}
          onSearchChange={(value) => {
            setSearch(value);
            setPage(0);
            setCursors([undefined]);
          }}
        />
        {result.isError && search === debouncedSearch && (
          <div
            role="alert"
            className="flex max-h-40 flex-col gap-2 overflow-y-auto break-words p-4"
          >
            <p className="text-sm text-destructive">{errorMessage(result.error)}</p>
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => {
                setPage(0);
                setCursors([undefined]);
                setAttempt((value) => value + 1);
              }}
            >
              <RefreshCw data-icon="inline-start" />
              Retry
            </Button>
          </div>
        )}
        {releaseError && (
          <p role="alert" className="p-4 text-sm text-destructive">
            {releaseError}
          </p>
        )}
        <WorkspaceSessionImportResults
          rows={rows}
          search={search}
          pending={pending}
          selectedSessionId={selected?.externalSessionId}
          page={page}
          hasNextPage={Boolean(result.data?.nextCursor)}
          onImport={submit}
          onPrevious={() => setPage(page - 1)}
          onNext={() => {
            const next = result.data?.nextCursor;
            if (next) {
              setCursors([...cursors.slice(0, page + 1), next]);
              setPage(page + 1);
            }
          }}
        />
      </div>
      {mutation.isError && (
        <div
          role="alert"
          className="flex max-h-40 shrink-0 flex-col gap-2 overflow-y-auto break-words"
        >
          <p className="text-sm text-destructive">{errorMessage(mutation.error)}</p>
          {selected && (
            <Button variant="outline" onClick={() => submit(selected)}>
              <RefreshCw data-icon="inline-start" />
              Retry import
            </Button>
          )}
        </div>
      )}
      {mutation.data?.openError && (
        <div
          role="alert"
          className="flex max-h-40 shrink-0 flex-col gap-2 overflow-y-auto break-words"
        >
          <p className="text-sm text-destructive">{mutation.data.openError}</p>
          <Button
            onClick={() => {
              if (mutation.data) {
                onImported(mutation.data.session);
                onClose();
              }
            }}
          >
            <MessageSquare data-icon="inline-start" />
            Open saved session
          </Button>
        </div>
      )}
    </>
  );
}
