import { embeddedRunner } from "@openducktor/frontend-core/connection/runner-selection";
import { type RunnerChoice, useRunners } from "@openducktor/frontend-core/queries/runners";
import { useShellPlatform } from "./shell-platform";

/**
 * The online runner on the computer of this app. Only this runner can open local apps. An app that
 * shows a remote host has none.
 */
export function useLocalRunner(): RunnerChoice["runner"] {
  const { remoteConnection } = useShellPlatform();
  const runner = embeddedRunner(useRunners().data);
  return !remoteConnection && runner?.status === "online" ? runner : undefined;
}
