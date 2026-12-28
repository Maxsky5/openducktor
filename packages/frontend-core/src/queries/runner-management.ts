import {
  isLoopbackHost,
  REMOTE_RUNNERS_CAPABILITY,
  type RunnerForgetPreview,
  type RunnerSummary,
  type RunnerTokenIssued,
  type RunnerTokenSummary,
} from "@openducktor/contracts";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { connectionHost } from "../connection/client-connection";
import { useHostClient } from "../connection/client-connection-react";
import { useHostCapability } from "../connection/use-host-capability";
import { isOutcomeUnknown } from "../lib/command-outcome";
import { useSingleFlightMutation } from "../lib/use-single-flight";
import { runnerQueryKeys, runnerTokensQueryOptions, useRunners } from "./runners";

export type RunnerChange =
  | { kind: "rename"; runnerId: string; displayName: string }
  | { kind: "revoke"; runnerId: string }
  | { kind: "forget"; runnerId: string }
  | { kind: "token"; runnerId?: string }
  | { kind: "revokeToken"; tokenId: string };

type IssuedToken = RunnerTokenIssued & {
  targetRunnerId: string | null;
  previousIds: Set<string>;
};

export const runnerLaunchers = [
  { value: "npx", label: "npx" },
  { value: "installed", label: "Installed CLI" },
] as const;
export type RunnerLauncher = (typeof runnerLaunchers)[number]["value"];

export function runnerStartCommand(launcher: RunnerLauncher) {
  return launcher === "npx" ? "npx @openducktor/web runner" : "openducktor runner";
}

export function runnerRegistration(serverUrl: string, launcher: RunnerLauncher) {
  const url = new URL(serverUrl);
  const local = isLoopbackHost(url.hostname);
  const http = url.protocol === "http:" && !local;
  let warning: string | null = null;
  if (local) {
    warning =
      "This address works only on the server machine. Set a public HTTPS endpoint to connect another computer.";
  } else if (http) {
    warning = "HTTP exposes credentials and work. Use --allow-http only on a protected network.";
  }
  // Quote the URL as one shell argument. The secret goes only to the hidden prompt.
  const address = url.href.replace(/\/$/, "").replaceAll("'", "%27");
  const command = `${runnerStartCommand(launcher)} --server '${address}'${http ? " --allow-http" : ""}`;
  const installHint =
    launcher === "npx"
      ? "If asked to install @openducktor/web, press y and Enter."
      : "Use the CLI from @openducktor/web. If it is not installed, select npx.";
  return { warning, command, installHint };
}

export const runnerRevocationWarning =
  "Tasks cannot run and session history will be unavailable until you register this runner again with its original data. A connected runner stops with its agents and terminals. A disconnected machine keeps its processes until it next contacts the server.";

/** An offline runner can still run. It reconnects by itself, so only a stopped one needs the command. */
export const runnerReconnectGuide = {
  running:
    "If the runner still runs, it reconnects by itself. Check its terminal and the network of that computer.",
  stopped:
    "If it stopped, run this command there again. Add its original profile or config directory.",
};

const countOf = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;

/** The confirmation text of the removal of a runner, on every client. */
export const runnerForgetWarning = {
  affected: ({ workspaces, tasks, sessions }: RunnerForgetPreview) =>
    `This affects ${countOf(workspaces, "workspace")}, ${countOf(tasks, "task")} and ${countOf(sessions, "saved session")}.`,
  consequence:
    "The server deletes the saved sessions of this runner and you cannot undo it. Its tasks stay and become free for another runner. Files, worktrees, branches and native history on the machine stay as they are.",
};

export const runnerForgetPreviewQueryOptions = (runnerId: string) =>
  queryOptions({
    queryKey: runnerQueryKeys.forgetPreview(runnerId),
    queryFn: ({ client }) => connectionHost(client).runnerForgetPreview(runnerId),
    // Other clients can change the work of the runner, so each confirmation counts again.
    staleTime: 0,
    gcTime: 0,
  });

function usePendingRunnerTokens(enabled: boolean) {
  const [now, setNow] = useState(Date.now);
  const tokens = useQuery({
    ...runnerTokensQueryOptions(),
    enabled,
    select: (rows) => rows.filter((row) => row.expiresAtMs > now),
  });
  const nextExpiry = tokens.data?.reduce((next, row) => Math.min(next, row.expiresAtMs), Infinity);
  useEffect(() => {
    if (!nextExpiry || nextExpiry === Infinity) return;
    const timer = setTimeout(
      () => setNow(Math.max(Date.now(), nextExpiry)),
      Math.max(0, nextExpiry - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [nextExpiry]);
  return tokens;
}

function registrationResult(issued: IssuedToken, runners: RunnerSummary[]) {
  // Redemption and the first live connection produce separate runner events.
  const matches = runners.filter(
    (runner) =>
      runner.kind === "remote" &&
      runner.status !== "revoked" &&
      (issued.targetRunnerId
        ? runner.runnerId === issued.targetRunnerId
        : !issued.previousIds.has(runner.runnerId)),
  );
  const registered = matches.length === 1 ? matches[0] : undefined;
  if (!registered) {
    return {
      title: "Token no longer active",
      message: "Check the runner list. If the machine did not connect, create a new token.",
      connected: null,
    };
  }
  if (registered.status !== "online") {
    return {
      title: "Runner registered",
      message: `Waiting for ${registered.displayName} to come online. Keep its terminal open and check it for errors.`,
      connected: null,
    };
  }
  return {
    title: "Runner connected",
    message: `${registered.displayName} is online. Keep its terminal open while you work.`,
    connected: registered,
  };
}

export type RunnerManagement = ReturnType<typeof useRunnerManagement>;

export function useRunnerManagement() {
  const client = useQueryClient();
  const host = useHostClient();
  const supported = useHostCapability(REMOTE_RUNNERS_CAPABILITY);
  const list = useRunners();
  const tokens = usePendingRunnerTokens(supported);
  const [issued, setIssued] = useState<IssuedToken | null>(null);
  const change = useSingleFlightMutation({
    mutationFn: async (request: RunnerChange) => {
      switch (request.kind) {
        case "token": {
          const previousIds = new Set(list.data?.runners.map(({ runnerId }) => runnerId));
          const token = await host.runnerTokenCreate(request.runnerId);
          const targetRunnerId = request.runnerId ?? null;
          const { tokenId, expiresAtMs } = token;
          // Only the non-secret reference can enter the query cache.
          client.setQueryData<RunnerTokenSummary[]>(runnerQueryKeys.tokens, (current) => [
            ...(current ?? []).filter((row) => row.tokenId !== tokenId),
            { tokenId, expiresAtMs, targetRunnerId },
          ]);
          setIssued({ ...token, targetRunnerId, previousIds });
          break;
        }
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
        case "forget":
          await host.runnerForget(request.runnerId);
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
  const result =
    issued && tokens.data && !tokens.data.some((row) => row.tokenId === issued.tokenId)
      ? registrationResult(issued, list.data?.runners ?? [])
      : null;
  return {
    supported,
    list,
    tokens,
    change,
    issued,
    result,
    dismissToken: () => setIssued(null),
  };
}
