import type { RunnerChoice } from "@openducktor/frontend-core/queries/runners";
import type { ReactElement } from "react";
import { cn } from "@/lib/utils";
import { ReconnectRunner } from "./reconnect-runner";
import { RunnerIcon } from "./runner-owner";

/** Fills a view that needs its runner, with the way back to an offline one. */
export function RunnerProblem({
  owner,
  notice,
  className,
}: {
  owner: RunnerChoice;
  notice: { title: string; message: string | null };
  className?: string;
}): ReactElement {
  const { runner, isPending } = owner;
  return (
    <div
      role="status"
      className={cn(
        "grid max-w-sm justify-items-center gap-2 text-center text-sm text-muted-foreground",
        className,
      )}
    >
      {isPending ? (
        "Loading runners…"
      ) : (
        <>
          <RunnerIcon status={runner?.status} className="mb-1 size-6" />
          <h2 className="break-words text-base font-semibold text-foreground">{notice.title}</h2>
          <p className="break-words">{notice.message}</p>
          {runner?.kind === "remote" && runner.status === "offline" ? (
            <ReconnectRunner align="center" className="mt-2 text-foreground" />
          ) : null}
        </>
      )}
    </div>
  );
}
