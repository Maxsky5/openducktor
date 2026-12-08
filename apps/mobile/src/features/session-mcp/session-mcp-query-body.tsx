import { errorMessage } from "@openducktor/frontend-core/lib/errors";
import type { ReactElement, ReactNode } from "react";
import { Callout } from "@/ui/callout";
import { EmptyState, ErrorState, LoadingState } from "@/ui/states";

export function SessionMcpQueryBody({
  isPending,
  isError,
  error,
  onRetry,
  loadingLabel,
  errorTitle,
  note,
  isEmpty,
  emptyMessage,
  children,
}: {
  isPending: boolean;
  isError: boolean;
  error: unknown;
  onRetry: () => void;
  loadingLabel: string;
  errorTitle: string;
  note?: string | null | undefined;
  isEmpty: boolean;
  emptyMessage: string;
  children: ReactNode;
}): ReactElement {
  if (isPending) return <LoadingState label={loadingLabel} />;
  if (isError) {
    return <ErrorState title={errorTitle} message={errorMessage(error)} onRetry={onRetry} />;
  }
  return (
    <>
      {note ? <Callout tone="info" title="Runtime note" message={note} /> : null}
      {isEmpty ? (
        <EmptyState icon="cable" title="No MCP servers" message={emptyMessage} />
      ) : (
        children
      )}
    </>
  );
}
