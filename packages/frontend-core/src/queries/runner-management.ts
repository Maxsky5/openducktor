import {
  isLoopbackHost,
  REMOTE_RUNNERS_CAPABILITY,
  type RunnerTokenIssued,
} from "@openducktor/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useHostClient } from "../connection/client-connection-react";
import { useHostCapability } from "../connection/use-host-capability";
import { isOutcomeUnknown } from "../lib/command-outcome";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import { runnerQueryKeys, runnerTokensQueryOptions, useRunners } from "./runners";

export type RunnerChange =
  | { kind: "rename"; runnerId: string; displayName: string }
  | { kind: "revoke"; runnerId: string }
  | { kind: "token"; runnerId?: string }
  | { kind: "revokeToken"; tokenId: string };

export function runnerRegistrationWarning(serverUrl: string): string | null {
  const url = new URL(serverUrl);
  if (isLoopbackHost(url.hostname))
    return "This address works only on the server machine. Set a public HTTPS endpoint to connect another machine.";
  return url.protocol === "http:"
    ? "HTTP exposes your credentials and work. Use HTTPS. On a protected network, add --allow-http to accept this risk for this address."
    : null;
}

export const runnerRevocationWarning =
  "Tasks cannot run and session history will be unavailable until you register this runner again with its original data. Revoking access does not stop processes on the machine.";

export function useRunnerManagement() {
  const client = useQueryClient();
  const host = useHostClient();
  const supported = useHostCapability(REMOTE_RUNNERS_CAPABILITY);
  const list = useRunners();
  const tokens = useQuery({ ...runnerTokensQueryOptions(), enabled: supported });
  const [issued, setIssued] = useState<RunnerTokenIssued | null>(null);
  const change = useSingleFlightMutation({
    mutationFn: async (request: RunnerChange) => {
      switch (request.kind) {
        case "token":
          setIssued(await host.runnerTokenCreate(request.runnerId));
          break;
        case "revokeToken":
          await host.runnerTokenRevoke(request.tokenId);
          setIssued((current) => (current?.tokenId === request.tokenId ? null : current));
          break;
        case "rename":
          await host.runnerRename(request.runnerId, request.displayName);
          break;
        case "revoke":
          await host.runnerRevoke(request.runnerId);
          break;
      }
    },
    onSettled: (_, error, request) => {
      if (error && !isOutcomeUnknown(error)) return;
      if (request.kind === "token" || request.kind === "revokeToken")
        void client.invalidateQueries({ queryKey: runnerQueryKeys.tokens });
      else if (error) void client.invalidateQueries({ queryKey: runnerQueryKeys.list });
    },
  });
  return { supported, list, tokens, change, issued, dismissToken: () => setIssued(null) };
}
