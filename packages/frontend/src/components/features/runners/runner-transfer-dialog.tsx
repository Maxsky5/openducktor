import { ModelPicker } from "@/components/features/agents/model-picker/model-picker";
import {
  ArrowRightLeft,
  ArrowRight,
  ChevronRight,
  MessageSquare,
  CircleAlert,
  CircleCheck,
  Info,
  RotateCcw,
  Square,
  TriangleAlert,
  X,
} from "lucide-react";
import {
  useTransferProgress,
  phaseLabel,
  useTransferDialog,
  useRunnerTransfer,
  useTransferModels,
  type TransferModelProps,
  type TransferRuntime,
  transferLabel,
} from "@openducktor/frontend-core/queries/runner-transfer";
import type { TransferOwner } from "@openducktor/contracts";
import { Fragment, type ReactNode, useId, useState } from "react";
import { RunnerIcon } from "./runner-owner";
import { AgentRuntimeIcon } from "@/components/features/agents/agent-runtime-icon";
import { ConfirmCloseButton, ConfirmHeader } from "@/components/features/confirm/confirm-parts";
import { TaskIdBadge } from "@/components/features/tasks/task-id-badge";
import { WorkspaceTile } from "@/components/layout/workspace-tile";
import { cn } from "@/lib/utils";
import { focusDialogContent } from "@/lib/focus-dialog-content";
import { CssPresenceReveal } from "@/components/ui/css-presence-reveal";
import { CopyIconButton } from "@/components/ui/copy-icon-button";
import { useCopyToClipboard } from "@/lib/use-copy-to-clipboard";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Spinner } from "@/components/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import {
  Dialog,
  DialogContent,
  DialogClose,
  useDialogPresence,
  DialogBody,
  DialogFooter,
} from "@/components/ui/dialog";

export function TransferButton({ owner }: { owner: TransferOwner }) {
  const { move, progress } = useTransferProgress(owner);
  const label = progress ? phaseLabel(progress) : transferLabel;
  if (!move) return null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          size="sm"
          variant="ghost"
          className={progress ? "min-w-0" : "size-8 p-0"}
          aria-label={label}
          onClick={() => move(owner)}
        >
          <ArrowRightLeft aria-hidden="true" />
          {progress && <span className="truncate">{label}</span>}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

type Transfer = ReturnType<typeof useRunnerTransfer>;
const noticeIcons = {
  warning: TriangleAlert,
  destructive: CircleAlert,
  info: Info,
  success: CircleCheck,
};
const actionIcons = { start: ArrowRight, cancel: X, retry_cleanup: RotateCcw, stop: Square };

function RunnerRoute({ transfer }: { transfer: Transfer }) {
  const {
    summary: { from, to },
    targets,
    target,
    busy,
    pending,
    changeDestination,
  } = transfer;
  if (!from) return null;
  const source = <RunnerCard label="From" runner={from} />;
  if (!to) {
    return (
      <div className="grid gap-4">
        {transfer.completed ? (
          <Alert variant="success" role="status">
            <CircleCheck aria-hidden="true" />
            <AlertTitle>Moved to {from.name}</AlertTitle>
          </Alert>
        ) : (
          source
        )}
        <fieldset className="grid min-w-0 gap-2">
          <legend className="mb-2 font-medium">
            {transfer.completed ? "Move again" : "Destination runner"}
          </legend>
          {targets.map(({ value, label, status, description, disabled }) => (
            <Button
              key={value}
              variant="outline"
              className={cn(
                "h-auto min-h-12 justify-start gap-3 whitespace-normal px-3 py-2.5 text-left",
                description && "disabled:opacity-100",
              )}
              disabled={disabled || busy || transfer.checking}
              onClick={() => target(value)}
            >
              <RunnerIcon status={status} className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                {label}
                {description && (
                  <span className="mt-1 block font-normal text-warning-muted">{description}</span>
                )}
              </span>
              {!disabled && <ChevronRight className="text-muted-foreground" aria-hidden="true" />}
            </Button>
          ))}
        </fieldset>
      </div>
    );
  }
  return (
    <>
      <div
        className={cn("@container rounded-lg border border-border bg-well-60 p-3 sm:p-4", dotGrid)}
      >
        {source}
        <MoveEdge />
        <RunnerCard label="To" runner={to}>
          {!pending && targets.length > 1 && (
            <Button
              size="sm"
              variant="outline"
              className="@max-xs:ml-auto"
              aria-label="Change destination"
              onClick={changeDestination}
              disabled={busy}
            >
              Change
            </Button>
          )}
        </RunnerCard>
      </div>
      {!pending && transfer.runtimes.length > 0 && (
        <ul
          aria-label="Models"
          className="@container grid gap-4 rounded-lg border border-border p-3"
        >
          {transfer.runtimes.map((runtime) => (
            <RuntimeModels key={runtime.sourceProfileId} transfer={transfer} runtime={runtime} />
          ))}
        </ul>
      )}
    </>
  );
}

const dotGrid =
  "bg-[radial-gradient(circle,color-mix(in_oklab,var(--muted-foreground)_40%,transparent)_0.75px,transparent_1.25px)] bg-size-[16px_16px] bg-top";

/** The link between the cards. Its ports sit on their edges, and the arrow stays clear of both. */
function MoveEdge() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 52"
      className="relative z-10 mx-auto -my-1.5 block h-13 w-3 fill-primary-emphasis stroke-primary-emphasis stroke-2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <circle cx="6" cy="6" r="4.5" />
      <path d="M6 16v13M2 29.5h8L6 36z" />
      <circle cx="6" cy="46" r="4.5" className="fill-card" />
    </svg>
  );
}

/** One runner of the move. In a narrow card, the control goes below a name that needs its space. */
function RunnerCard({
  label,
  runner: { name, status, statusLabel },
  children,
}: {
  label: string;
  runner: NonNullable<Transfer["summary"]["from"]>;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2.5 rounded-lg border border-border bg-card p-3 shadow-sm @max-xs:flex-wrap">
      <RunnerIcon status={status} className="size-4.5 text-muted-foreground" />
      {/* The limit keeps the name beside its icon, which takes 1.75rem with the gap. */}
      <div className="min-w-0 flex-1 @max-xs:max-w-[calc(100%-1.75rem)] @max-xs:basis-auto">
        <div className="text-xs text-muted-foreground">{label}</div>
        <div
          className={cn(
            "leading-5 font-medium",
            status && status !== "online" && "text-warning-muted",
          )}
        >
          {name}
          {statusLabel && <span className="sr-only">, {statusLabel}</span>}
        </div>
      </div>
      {children}
    </div>
  );
}

/** The models that continue in one runtime profile. The icon shows the runtime. */
function RuntimeModels({ transfer, runtime }: { transfer: Transfer; runtime: TransferRuntime }) {
  const id = useId();
  const { review, choice: move, busy, replace } = transfer;
  const { kind, models, profile, choice, sourceProfileId, editable } = runtime;
  return (
    <li className="grid gap-3">
      <div
        className={cn(
          "grid items-center gap-2",
          choice && "@sm:grid-cols-[minmax(0,1fr)_11rem] @sm:gap-x-4",
        )}
      >
        <div className="flex min-w-0 items-center gap-2.5 leading-5">
          <span className="flex w-4.5 shrink-0 justify-center" title={runtime.runtime}>
            <AgentRuntimeIcon runtimeKind={kind} />
          </span>
          <div id={id} className="min-w-0">
            <span className="sr-only">{runtime.runtime}</span>
            {models.map((model) => (
              <div key={model} className="font-medium">
                {model}
              </div>
            ))}
            <div className={models.length ? "text-xs text-muted-foreground" : "font-medium"}>
              {profile}
            </div>
          </div>
        </div>
        {choice && (
          <div className="min-w-0">
            <Combobox
              disabled={busy}
              triggerAriaLabelledBy={id}
              options={choice.options}
              value={choice.selectedId ?? ""}
              onValueChange={(targetProfileId) =>
                transfer.profile({ kind, sourceProfileId, targetProfileId })
              }
              placeholder="Choose a profile"
              wrapOptionLabels
            />
          </div>
        )}
      </div>
      {review &&
        move.targetRunnerId &&
        editable.map((row) => (
          <ReplacementModel
            key={row.memberId}
            review={review}
            row={row}
            runnerId={move.targetRunnerId!}
            replace={replace}
          />
        ))}
    </li>
  );
}

function ReplacementModel(props: TransferModelProps) {
  const id = useId();
  const { runtimes, favoriteState, selection, choose, effort, speed, label, error } =
    useTransferModels(props);
  return (
    <div role="group" aria-labelledby={id} className="grid min-w-0 gap-1.5 pl-7">
      <p id={id} className="text-xs text-muted-foreground">
        {label}
      </p>
      {error ? (
        <Alert variant="destructive">{error}</Alert>
      ) : (
        <ModelPicker
          runnerId={props.runnerId}
          runtimes={runtimes}
          value={selection}
          favoriteState={favoriteState}
          selectionPolicy={{ kind: "editable" }}
          options={{ effort, speed: { control: speed } }}
          onValueChange={choose}
        />
      )}
    </div>
  );
}

/** The full folders of the move. They stay closed, because the runner names tell the route. */
function FolderPaths({ folders }: Pick<Transfer["summary"], "folders">) {
  const id = useId();
  const [open, setOpen] = useState(false);
  if (!folders.length) return null;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        className="flex items-center gap-1.5 rounded-sm py-0.5 text-xs font-medium text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
        onClick={() => setOpen(!open)}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "size-3.5 transition-transform duration-200 ease-(--motion-ease-out)",
            open && "rotate-90",
          )}
        />
        Folder paths
      </button>
      <CssPresenceReveal open={open}>
        <ul id={id} className="grid gap-3 pt-2 pl-5">
          {folders.map((folder) => (
            <FolderPath key={folder.side} {...folder} />
          ))}
        </ul>
      </CssPresenceReveal>
    </div>
  );
}

function FolderPath({ side, runner, path }: Transfer["summary"]["folders"][number]) {
  const { copied, copyToClipboard } = useCopyToClipboard({ successMessage: "Path copied" });
  return (
    <li className="flex min-w-0 items-start gap-2 text-xs leading-5">
      <div className="min-w-0 flex-1">
        <div className="text-muted-foreground">{runner}</div>
        <div className="select-text font-mono">
          {/* A long path wraps after a separator, and a copy of the text stays exact. */}
          {Array.from(path.matchAll(/[^\\/]*[\\/]|[^\\/]+$/g), (part) => (
            <Fragment key={part.index}>
              {part[0]}
              <wbr />
            </Fragment>
          ))}
        </div>
      </div>
      <CopyIconButton
        ariaLabel={`Copy ${side} path`}
        tooltipLabel={`Copy ${side} path`}
        copied={copied}
        onClick={() => void copyToClipboard(path)}
        className="shrink-0 border-transparent bg-transparent shadow-none"
      />
    </li>
  );
}

function MoveSummary({ summary, move }: Pick<Transfer, "summary" | "move">) {
  return (
    <>
      {summary.notices.map(({ tone, title, message }) => {
        const Icon = noticeIcons[tone];
        return (
          <Alert
            key={title + message}
            variant={tone === "info" ? "default" : tone}
            role={tone === "destructive" ? "alert" : "status"}
          >
            <Icon aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <AlertTitle>{title}</AlertTitle>
              {message && <AlertDescription>{message}</AlertDescription>}
            </div>
          </Alert>
        );
      })}
      {move?.actionOutput && (
        <pre className="select-text whitespace-pre-wrap rounded-md bg-muted p-3 text-xs">
          {move.actionOutput}
        </pre>
      )}
      {move?.active.map((item) => (
        <p key={item.itemId}>
          {item.label}
          {item.error && <span className="block text-destructive">{item.error}</span>}
        </p>
      ))}
      {move?.held.map((item) => (
        <p key={item.id}>
          {item.label} · {item.reason}
        </p>
      ))}
    </>
  );
}

function TransferHeader({ transfer }: { transfer: Transfer }) {
  const { title, subject, workspace, heading, description } = transfer;
  return (
    <ConfirmHeader
      icon={subject.kind === "task" ? ArrowRightLeft : MessageSquare}
      title={heading}
      description={description}
    >
      <div className="flex min-w-0 items-start gap-3">
        {workspace && <WorkspaceTile workspace={workspace} size="md" />}
        <div className="min-w-0 space-y-1">
          <div
            className="line-clamp-2 text-base font-semibold leading-5 wrap-anywhere"
            title={title}
          >
            {title}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span className="truncate">{workspace?.workspaceName ?? subject.workspaceId}</span>
            {subject.kind === "task" && (
              <>
                <span aria-hidden="true">·</span>
                <TaskIdBadge taskId={subject.taskId} className="min-w-0 max-w-full" />
              </>
            )}
            {transfer.checking && (
              <Spinner className="size-3.5" label="Checking runners and sessions" />
            )}
          </div>
        </div>
      </div>
    </ConfirmHeader>
  );
}

function TransferBody({ owner }: { owner: TransferOwner }) {
  const transfer = useRunnerTransfer(owner);
  const { pending, summary, move, actions, error, loading, submitting, busy, retry, act } =
    transfer;
  const ErrorIcon = noticeIcons[transfer.errorTone];
  const footer = actions.filter((action) => !action.itemId);
  const actionButton = (action: Transfer["actions"][number]) => {
    const Icon = actionIcons[action.action];
    const running = submitting?.action === action.action && submitting.itemId === action.itemId;
    return (
      <Button
        type="button"
        key={action.itemId ?? action.action}
        className="max-w-full whitespace-normal wrap-anywhere"
        disabled={action.disabled || busy}
        variant={
          action.action === "stop" ? "warning" : action.action === "cancel" ? "outline" : "default"
        }
        onClick={() => act(action)}
      >
        {running ? (
          <Spinner className="size-4" />
        ) : (
          <Icon data-icon="inline-start" aria-hidden="true" />
        )}
        {action.label}
      </Button>
    );
  };
  return (
    <DialogContent
      className="max-w-lg overflow-hidden p-0"
      onOpenAutoFocus={focusDialogContent}
      closeButton={<ConfirmCloseButton />}
      loading={loading}
      loadingLabel="Checking runners and sessions…"
    >
      <TransferHeader transfer={transfer} />
      <DialogBody bleed className="mx-0 grid grid-cols-1 gap-4 pb-6 text-sm wrap-anywhere">
        <RunnerRoute transfer={transfer} />
        <MoveSummary summary={summary} move={move} />
        {actions.filter((action) => action.itemId).map(actionButton)}
        {error && (
          <Alert
            variant={transfer.errorTone}
            role={transfer.errorTone === "warning" ? "status" : "alert"}
          >
            <ErrorIcon aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <FolderPaths folders={summary.folders} />
      </DialogBody>
      {(!pending || footer.length > 0) && (
        <DialogFooter
          className={`mt-0 border-t border-border px-6 py-4 ${pending && footer.length === 1 ? "justify-end" : ""}`}
        >
          {!pending && (
            <DialogClose asChild>
              <Button variant="outline">
                {transfer.completed || !transfer.choice.targetRunnerId ? "Close" : "Cancel"}
              </Button>
            </DialogClose>
          )}
          {error && !pending && (
            <Button variant="outline" onClick={retry}>
              <RotateCcw aria-hidden="true" />
              Review again
            </Button>
          )}
          {(!error || pending) && footer.map(actionButton)}
        </DialogFooter>
      )}
    </DialogContent>
  );
}

export function RunnerTransferDialog() {
  const { owner, visible, close } = useTransferDialog();
  const mounted = useDialogPresence(!!visible);
  if (!mounted || !owner) return null;
  return (
    <Dialog
      open={!!visible}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <TransferBody key={JSON.stringify(owner)} owner={owner} />
    </Dialog>
  );
}
