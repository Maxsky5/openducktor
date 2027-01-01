import { machineAlertSummary } from "@openducktor/core";
import type { ResourceMeasure } from "@openducktor/frontend-core/runners/resource-measures";
import {
  Cpu,
  FolderGit2,
  HardDrive,
  type LucideIcon,
  MemoryStick,
  TriangleAlert,
} from "lucide-react";
import type { ReactElement } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

type MeasureProps = { measure: ResourceMeasure; runnerName: string };
type MeasuresProps = { measures: readonly ResourceMeasure[]; runnerName: string };

const MEASURE_ICONS = {
  cpu: Cpu,
  memory: MemoryStick,
  disk: HardDrive,
  repositories: FolderGit2,
  windows_drives: HardDrive,
} satisfies Record<ResourceMeasure["kind"], LucideIcon>;

/** A problem has its own icon, so its color is never the only signal. */
function MeasureIcon({ measure, runnerName }: MeasureProps): ReactElement {
  const { alert, kind } = measure;
  const Icon = alert ? TriangleAlert : MEASURE_ICONS[kind];
  return (
    <>
      <Icon
        className={cn(
          "size-3.5 shrink-0",
          alert ? "text-destructive-muted" : "text-muted-foreground",
        )}
        aria-hidden="true"
      />
      {alert ? <span className="sr-only">{machineAlertSummary(alert, runnerName)}</span> : null}
    </>
  );
}

/** The used part. The text beside it has the value, so it stays silent. */
function UsageMeter({ measure: { content, alert } }: { measure: ResourceMeasure }): ReactElement {
  return (
    <span aria-hidden="true" className="block h-1 min-w-0 overflow-hidden rounded-full bg-muted">
      {content.kind === "value" ? (
        // The fill slides in its track, so its end stays round and only the compositor works.
        <span
          className={cn(
            "block h-full rounded-full transition-transform duration-500 ease-(--motion-ease-out) motion-reduce:transition-none",
            alert ? "bg-destructive-accent" : "bg-foreground/70",
          )}
          style={{ transform: `translateX(${(content.usedShare - 1) * 100}%)` }}
        />
      ) : null}
    </span>
  );
}

/** The used part stands out, and its total stays quiet. */
function MeasureAmount({
  measure: { content, alert },
}: {
  measure: ResourceMeasure;
}): ReactElement {
  if (content.kind === "loading")
    return (
      <>
        <Skeleton className="fade-in-late h-2.5 w-12" aria-hidden="true" />
        <span className="sr-only">Loading</span>
      </>
    );
  if (content.kind === "unavailable")
    return (
      <span className="text-muted-foreground" title={content.reason}>
        Unavailable
      </span>
    );
  return (
    <span
      className={cn(
        "whitespace-nowrap tabular-nums",
        alert ? "text-destructive-muted" : "text-muted-foreground",
      )}
    >
      <span className={cn("font-semibold", !alert && "text-foreground")}>{content.amount}</span>
      {content.total ? ` / ${content.total}` : null}
    </span>
  );
}

/** The measures as short texts in one line, for the header of a machine. */
export function ResourceSummary({ measures, runnerName }: MeasuresProps): ReactElement {
  return (
    <ul
      aria-label={`Resources of ${runnerName}`}
      className="flex shrink-0 items-center gap-3 text-xs"
    >
      {measures.map((measure) => (
        <li key={measure.key} className="flex items-center gap-1" title={measure.label}>
          <MeasureIcon measure={measure} runnerName={runnerName} />
          <span className="sr-only">{measure.label}</span>
          <MeasureAmount measure={measure} />
        </li>
      ))}
    </ul>
  );
}

/** One line for each measure. The labels, the meters, and the values share their columns. */
export function ResourceRows({
  measures,
  runnerName,
  className,
  rowClassName,
}: MeasuresProps & { className?: string; rowClassName?: string }): ReactElement {
  return (
    <dl
      aria-label={`Resources of ${runnerName}`}
      className={cn(
        "grid grid-cols-[minmax(0,auto)_minmax(3rem,1fr)_auto] gap-x-4 text-xs",
        className,
      )}
    >
      {measures.map((measure) => (
        <div
          key={measure.key}
          className={cn("col-span-full grid h-7 grid-cols-subgrid items-center", rowClassName)}
        >
          <dt className="flex min-w-0 items-center gap-2.5">
            <MeasureIcon measure={measure} runnerName={runnerName} />
            <span
              className={cn("truncate font-medium", measure.alert && "text-destructive-muted")}
              title={measure.label}
            >
              {measure.label}
            </span>
          </dt>
          <dd className="col-span-2 grid grid-cols-subgrid items-center">
            <UsageMeter measure={measure} />
            <span className="justify-self-end">
              <MeasureAmount measure={measure} />
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
