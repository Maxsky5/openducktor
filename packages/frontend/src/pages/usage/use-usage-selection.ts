import {
  type RunnerSummary,
  type RuntimeKind,
  type UsageRangeInput,
  type UsageReportReadInput,
  type UsageSource,
  splitUsageId,
} from "@openducktor/contracts";
import { useEffect, useState } from "react";
import { splitsBySource } from "./usage-format";

/** What the user chose in the filters. */
export type UsageChoice = {
  range: UsageRangeInput;
  /** Null for all runtimes. */
  runtime: RuntimeKind | null;
  /** One history folder of `runtime`, such as one of two logins. */
  sourceId: string | null;
  /** Null for all runners. */
  runnerId: string | null;
};

/** What the registered runners have to choose from. Sources are unknown until their runner answers. */
export type UsageOffer = {
  registered: readonly RunnerSummary[];
  runtimes: readonly RuntimeKind[];
  sources: readonly UsageSource[] | undefined;
};

/** The choice that applies to an offer, and what the menus show for it. */
export type UsageSelection = UsageChoice & {
  /** The runtimes and sources of the selected runner, or of all runners. */
  offeredRuntimes: readonly RuntimeKind[];
  offeredSources: readonly UsageSource[] | undefined;
};

/**
 * Applies a choice to an offer. A runner that is no longer registered falls back to all runners. A
 * runtime or a source that the selected runner does not have falls back to all runtimes. A source
 * applies only while the menu lists sources: otherwise the page would not name this limit.
 */
export const resolveUsageSelection = (
  choice: UsageChoice,
  { registered, runtimes, sources }: UsageOffer,
): UsageSelection => {
  const runnerId = registered.some((runner) => runner.runnerId === choice.runnerId)
    ? choice.runnerId
    : null;
  const own =
    runnerId === null
      ? sources
      : sources?.filter((source) => splitUsageId(source.id).runnerId === runnerId);
  const offeredRuntimes =
    runnerId === null || !own
      ? runtimes
      : runtimes.filter((runtime) => own.some((source) => source.runtimeKind === runtime));
  const { runtime, sourceId } = choice;
  const offered =
    runtime !== null &&
    offeredRuntimes.includes(runtime) &&
    (sourceId === null || !own || own.some((source) => source.id === sourceId));
  return {
    range: choice.range,
    runnerId,
    runtime: offered ? runtime : null,
    sourceId: offered && (!own || splitsBySource(own)) ? sourceId : null,
    offeredRuntimes,
    offeredSources: own,
  };
};

export const usageReadInputOf = ({
  range,
  runtime,
  sourceId,
  runnerId,
}: UsageChoice): UsageReportReadInput => ({
  range,
  runtime,
  ...(sourceId !== null && { usageSourceId: sourceId }),
  ...(runnerId !== null && { targetRunnerId: runnerId }),
});

const INITIAL_CHOICE: UsageChoice = {
  range: { kind: "last_30_days" },
  runtime: null,
  sourceId: null,
  runnerId: null,
};

/**
 * The filters of the page. A runtime or a source that the offer drops stays dropped when the offer
 * grows again. A runner applies again once it is registered again.
 */
export const useUsageSelection = (offer: UsageOffer, offerLoaded: boolean) => {
  const [choice, setChoice] = useState(INITIAL_CHOICE);
  const selection = resolveUsageSelection(choice, offer);
  const { runtime, sourceId } = selection;
  useEffect(() => {
    if (!offerLoaded) return;
    setChoice((current) =>
      current.runtime === runtime && current.sourceId === sourceId
        ? current
        : { ...current, runtime, sourceId },
    );
  }, [offerLoaded, runtime, sourceId]);
  const choose = (change: Partial<UsageChoice>) =>
    setChoice((current) => ({ ...current, ...change }));
  return { selection, choose };
};
