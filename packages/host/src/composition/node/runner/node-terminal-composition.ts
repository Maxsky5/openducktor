import { Effect } from "effect";
import {
  createTerminalService,
  type TerminalService,
} from "../../../application/terminals/terminal-service";
import type { TerminalCommandService } from "../../../application/terminals/terminal-command";
import type { TerminalTargetServices } from "../../../application/terminals/terminal-target";
import { createTerminalLaunchEnvironment } from "../../../infrastructure/terminals/terminal-launch-environment";
import type { ProcessStartAdmissionPort } from "../../../ports/process-start-admission-port";
import type { NodeHostDefaultPorts } from "./node-machine-ports";

/** The terminals of the embedded runner. Only the runner core builds them. */
export const createNodeTerminalService = ({
  ports,
  processStartAdmission,
  taskWorktrees,
  workspaceSessions,
  runnerId,
}: {
  runnerId: string;
  ports: Pick<NodeHostDefaultPorts, "filesystem" | "git" | "terminalPty" | "readEnv">;
  processStartAdmission: ProcessStartAdmissionPort;
  taskWorktrees: TerminalTargetServices["taskWorktrees"];
  workspaceSessions: TerminalTargetServices["workspaceSessions"];
}): TerminalService & TerminalCommandService =>
  Effect.runSync(
    createTerminalService({
      runnerId,
      processStartAdmission,
      filesystem: ports.filesystem,
      git: ports.git,
      taskWorktrees,
      workspaceSessions,
      ptyPort: ports.terminalPty,
      launchEnvironment: createTerminalLaunchEnvironment({ readEnv: ports.readEnv }),
    }),
  );
