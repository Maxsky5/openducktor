import { RunnerPicker } from "@/components/features/runners/runner-picker";
import { RunnerProblem } from "@/components/features/runners/runner-problem";
import {
  type RunnerChoice,
  runnerNotice,
  useRunnerSelection,
} from "@openducktor/frontend-core/queries/runners";
import { type AgentAssetKind, type AgentAssetScope } from "@openducktor/contracts";
import {
  refreshAgentAssetReads,
  useAgentAssetScope,
  useAgentAssetSnapshots,
} from "@openducktor/frontend-core/agent-assets/agent-asset-queries";
import {
  type AgentAssetCopy,
  addTarget,
  agentAssetTargets,
  buildAgentAssetRows,
  creatableOfSnapshots,
  filterAgentAssetRows,
} from "@openducktor/frontend-core/agent-assets/agent-asset-rows";
import { useSharedValue } from "@openducktor/frontend-core/lib/use-shared-value";
import { useWorkspaceAccess } from "@openducktor/frontend-core/workspaces/use-workspace-checkout";
import { hasRepository } from "@openducktor/frontend-core/workspaces/workspace-functions";
import { useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCcw } from "lucide-react";
import {
  Activity,
  type ReactElement,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { useDialogPresence } from "@/components/ui/dialog";
import { returnFocusOnClose } from "@/components/ui/open-dialogs";
import { ToolbarSearchField } from "@/components/ui/search-field";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { useActiveWorkspace } from "@/state/app-state-provider";
import type { ActiveWorkspace } from "@/types/state-slices";
import { AgentAssetDeleteDialog } from "./agent-asset-delete-dialog";
import { AgentAssetFormDialog } from "./agent-asset-form-dialog";
import { AgentAssetRuntimeStatus } from "./agent-asset-runtime-status";
import { type AgentAssetFormState, createFormState, editFormState } from "./agent-asset-form-model";
import { KIND_LABELS, LEVEL_LABELS, runtimeLabel } from "./agent-asset-labels";
import {
  AgentAssetLoadFailed,
  AgentAssetNoAssets,
  AgentAssetNoMatches,
} from "./agent-asset-empty-state";
import { AgentAssetScopeProvider } from "./agent-asset-scope";
import { AgentAssetTable, type AgentAssetTableActions } from "./agent-asset-table";
import { AgentAssetTableSkeleton } from "./agent-asset-table-frame";

const TABS: readonly AgentAssetKind[] = ["mcp_server", "skill", "subagent"];

const byKindOf = <Value,>(valueOf: (kind: AgentAssetKind) => Value) =>
  ({
    mcp_server: valueOf("mcp_server"),
    skill: valueOf("skill"),
    subagent: valueOf("subagent"),
  }) satisfies Record<AgentAssetKind, Value>;

const focusedElement = (): HTMLElement | null => {
  const focused = document.activeElement;
  return focused instanceof HTMLElement ? focused : null;
};

export function AgentAssetsPage(): ReactElement | null {
  const activeWorkspace = useActiveWorkspace();
  const scope = useAgentAssetScope(activeWorkspace);
  const target = useRunnerSelection();
  const userLevelOnly = activeWorkspace !== null && !hasRepository(activeWorkspace);
  return (
    <section className="flex min-h-0 flex-1 flex-col">
      {scope ? (
        <AgentAssetsScopedContent
          key={scope.runnerId}
          scope={scope}
          activeWorkspace={scope.workspace || userLevelOnly ? activeWorkspace : null}
          userLevelOnly={userLevelOnly}
          target={target}
        />
      ) : target.isPending ? null : (
        <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
          <AgentAssetsHeader target={target} workspaceName={null} userLevelOnly={userLevelOnly} />
          <RunnerProblem
            owner={target}
            notice={runnerNotice(target, {
              title: "Agent assets unavailable",
              offline: "Reconnect the runner to see its assets.",
            })}
            className="m-auto"
          />
        </div>
      )}
    </section>
  );
}

/** The page title, with the runner of the assets at the end of its line. */
function AgentAssetsHeader({
  target,
  workspaceName,
  userLevelOnly,
}: {
  target: RunnerChoice;
  /** The workspace whose repository level shows, or null. */
  workspaceName: string | null;
  /** True for No project, which has no repository level. */
  userLevelOnly: boolean;
}): ReactElement {
  const withoutRepository = userLevelOnly
    ? "Skills, subagents, and MCP servers of each runtime, at user level. Changes apply to new agent sessions."
    : "Skills, subagents, and MCP servers of each runtime, at user level. Open a workspace to see its own assets. Changes apply to new agent sessions.";
  return (
    <div className="electron-titlebar-safe-area flex min-w-0 flex-wrap items-start justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-[1_1_20rem] flex-col gap-0.5">
        <h2 className="text-lg font-semibold">Agent assets</h2>
        <p className="text-sm text-muted-foreground">
          {workspaceName
            ? `Skills, subagents, and MCP servers of each runtime, at user level and in ${workspaceName}. Changes apply to new agent sessions.`
            : withoutRepository}
        </p>
      </div>
      <RunnerPicker
        choice={target}
        showReason={false}
        className="w-56 max-w-full"
        triggerClassName="w-full"
      />
    </div>
  );
}

function AgentAssetsScopedContent({
  scope,
  activeWorkspace,
  userLevelOnly,
  target,
}: {
  scope: AgentAssetScope;
  activeWorkspace: ActiveWorkspace | null;
  userLevelOnly: boolean;
  target: RunnerChoice;
}): ReactElement {
  const checkout = useWorkspaceAccess(activeWorkspace, scope.runnerId);
  const workspaceName = userLevelOnly ? null : (activeWorkspace?.workspaceName ?? null);
  const queryClient = useQueryClient();
  const snapshots = useAgentAssetSnapshots(scope);
  const creatable = useSharedValue(useMemo(() => creatableOfSnapshots(snapshots), [snapshots]));
  const targets = useMemo(() => agentAssetTargets(creatable), [creatable]);
  const [tab, setTab] = useState<AgentAssetKind>("mcp_server");
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search);
  const [form, setForm] = useState<{ key: number; state: AgentAssetFormState } | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const formMounted = useDialogPresence(formOpen);
  const [deleting, setDeleting] = useState<{
    copy: AgentAssetCopy;
    others: readonly AgentAssetCopy[];
  } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const deleteMounted = useDialogPresence(deleteOpen);
  const [isRefreshing, setIsRefreshing] = useState(false);
  // The control that opened a dialog. Radix returns the focus only to a dialog trigger.
  const openerRef = useRef<HTMLElement | null>(null);
  const onCloseAutoFocus = returnFocusOnClose(() => openerRef.current);

  const { runtimes } = targets;
  const loadingRuntimes = useMemo(
    () =>
      snapshots
        .filter((snapshot) => snapshot.assets.status === "loading")
        .map((snapshot) => snapshot.runtimeKind),
    [snapshots],
  );
  const isLoading = loadingRuntimes.length > 0;
  const failedRuntimes = useSharedValue(
    useMemo(
      () =>
        snapshots
          .filter((snapshot) => snapshot.assets.status === "failed")
          .map((snapshot) => snapshot.runtimeKind),
      [snapshots],
    ),
  );
  const othersLoaded = snapshots.some((snapshot) => snapshot.assets.status === "loaded");

  const openForm = useCallback((state: AgentAssetFormState) => {
    openerRef.current = focusedElement();
    setForm((current) => ({ key: (current?.key ?? 0) + 1, state }));
    setFormOpen(true);
  }, []);

  const refresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      await refreshAgentAssetReads(queryClient);
    } finally {
      setIsRefreshing(false);
    }
  }, [queryClient]);

  const actions = useMemo<AgentAssetTableActions>(
    () => ({
      onEdit: (copy, row) => openForm(editFormState({ copy, otherCopies: row.copies })),
      onDelete: (copy, row) => {
        openerRef.current = focusedElement();
        setDeleting({ copy, others: row.copies.filter((other) => other.id !== copy.id) });
        setDeleteOpen(true);
      },
      add: (row, runtimeKind) => {
        const target = addTarget(targets, row, runtimeKind);
        if (target.status === "read_only") {
          return { reason: "Its only copies are read-only, so none can be copied." };
        }
        if (target.status === "no_store") {
          return {
            reason: `${runtimeLabel(runtimeKind)} has no ${LEVEL_LABELS[target.level].toLowerCase()}-level ${KIND_LABELS[row.kind].nouns}.`,
          };
        }
        return {
          run: () =>
            openForm(
              editFormState({
                copy: target.copy,
                addRuntime: runtimeKind,
                otherCopies: row.copies,
              }),
            ),
        };
      },
    }),
    [targets, openForm],
  );

  const rowsByKind = useSharedValue(
    useMemo(() => byKindOf((kind) => buildAgentAssetRows(snapshots, kind)), [snapshots]),
  );
  const matchesByKind = useMemo(
    () => byKindOf((kind) => filterAgentAssetRows(rowsByKind[kind], deferredSearch)),
    [rowsByKind, deferredSearch],
  );
  const creatableRuntimes = useMemo(
    () => runtimes.filter((runtimeKind) => targets.canCreate(runtimeKind, tab, "user")),
    [runtimes, targets, tab],
  );
  const newAsset = useCallback(
    () => openForm(createFormState({ kind: tab, level: "user", runtimes: creatableRuntimes })),
    [openForm, tab, creatableRuntimes],
  );
  const clearSearch = useCallback(() => setSearch(""), []);
  const searching = deferredSearch.trim() !== "";
  const canCreate = creatableRuntimes.length > 0;
  const emptyByKind = useMemo(
    () =>
      byKindOf((kind) => {
        if (searching) return <AgentAssetNoMatches kind={kind} onClearSearch={clearSearch} />;
        if (failedRuntimes.length > 0)
          return (
            <AgentAssetLoadFailed
              kind={kind}
              failedRuntimes={failedRuntimes}
              othersLoaded={othersLoaded}
              isRetrying={isRefreshing}
              onRetry={() => void refresh()}
            />
          );
        return <AgentAssetNoAssets kind={kind} onCreate={canCreate ? newAsset : null} />;
      }),
    [
      searching,
      clearSearch,
      failedRuntimes,
      othersLoaded,
      isRefreshing,
      refresh,
      canCreate,
      newAsset,
    ],
  );

  return (
    <AgentAssetScopeProvider scope={scope} checkout={checkout}>
      <div className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden">
        <Tabs
          value={tab}
          onValueChange={(value) => {
            const next = TABS.find((kind) => kind === value);
            if (next) setTab(next);
          }}
          className="flex min-h-0 flex-1 flex-col gap-4 p-4"
        >
          <header className="flex flex-col gap-4">
            <AgentAssetsHeader
              target={target}
              workspaceName={workspaceName}
              userLevelOnly={userLevelOnly}
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <TabsList aria-label="Asset type" variant="segmented">
                {TABS.map((kind) => (
                  <TabsTrigger key={kind} value={kind} className="group flex-none gap-2 px-3">
                    {KIND_LABELS[kind].many}
                    {loadingRuntimes.length > 0 ? (
                      <span className="h-3 w-4 animate-pulse rounded-sm bg-muted-foreground/20" />
                    ) : (
                      <span className="font-normal tabular-nums text-muted-foreground">
                        {matchesByKind[kind].length}
                      </span>
                    )}
                  </TabsTrigger>
                ))}
              </TabsList>
              <div className="flex min-w-0 flex-[1_1_22rem] items-center justify-end gap-2">
                <div className="min-w-0 flex-1">
                  <ToolbarSearchField
                    id="agent-assets-search"
                    label={`Search ${KIND_LABELS[tab].nouns}`}
                    placeholder={`Search ${KIND_LABELS[tab].nouns}`}
                    value={search}
                    size="lg"
                    onValueChange={setSearch}
                  />
                </div>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      size="icon"
                      variant="outline"
                      className="size-9"
                      disabled={isRefreshing}
                      onClick={() => void refresh()}
                      aria-label="Refresh"
                    >
                      <RefreshCcw className={cn("size-4", isRefreshing && "animate-spin")} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>Read the assets of every runtime again</TooltipContent>
                </Tooltip>
                <Button
                  type="button"
                  className="gap-1.5"
                  disabled={creatableRuntimes.length === 0}
                  onClick={newAsset}
                >
                  <Plus className="size-4" />
                  New {KIND_LABELS[tab].noun}
                </Button>
              </div>
            </div>
          </header>
          <AgentAssetRuntimeStatus snapshots={snapshots} />
          {TABS.map((kind) => (
            <TabsContent
              key={kind}
              value={kind}
              forceMount
              className="mt-0 flex min-h-0 flex-1 flex-col"
            >
              <Activity mode={tab === kind ? "visible" : "hidden"}>
                {/* A row joins the copies of every runtime, so the table waits for every list.
                    A row that a later list adds would push the rows below it down. */}
                {isLoading ? (
                  <AgentAssetTableSkeleton
                    kind={kind}
                    runtimes={runtimes}
                    loadingRuntimes={loadingRuntimes}
                  />
                ) : (
                  <AgentAssetTable
                    runtimes={runtimes}
                    rows={matchesByKind[kind]}
                    empty={emptyByKind[kind]}
                    actions={actions}
                  />
                )}
              </Activity>
            </TabsContent>
          ))}
        </Tabs>
        {formMounted && form ? (
          <AgentAssetFormDialog
            key={form.key}
            open={formOpen}
            onOpenChange={setFormOpen}
            onCloseAutoFocus={onCloseAutoFocus}
            initialState={form.state}
            workspaceName={workspaceName}
            targets={targets}
          />
        ) : null}
        {deleteMounted && deleting ? (
          <AgentAssetDeleteDialog
            key={deleting.copy.id}
            open={deleteOpen}
            onOpenChange={setDeleteOpen}
            onCloseAutoFocus={onCloseAutoFocus}
            copy={deleting.copy}
            otherCopies={deleting.others}
          />
        ) : null}
      </div>
    </AgentAssetScopeProvider>
  );
}
