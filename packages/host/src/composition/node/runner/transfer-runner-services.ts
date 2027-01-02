import { createHash } from "node:crypto";
import type { TRANSFER_OPERATIONS } from "@openducktor/contracts/runner-link";
import { transferFiles } from "../../../adapters/attachments/transfer-files";
import { createTransferFolder } from "../../../adapters/filesystem/transfer-folder";
import { transferGit } from "../../../adapters/git/transfer-git";
import { createTransferStream } from "../../../adapters/runner-link/runner-side/runner-transfer-stream";
import {
  createWorktreeActionRunner,
  type WorktreeActionTerminals,
} from "../../../application/actions/worktree-action-runner";
import { createWorktreeHooks } from "../../../application/runner-steps/tasks/workflow-hooks";
import { createRunnerTransfers } from "../../../application/runner-steps/transfers/runner-transfer-operations";
import type { RunnerTransferDependencies } from "../../../application/runner-steps/transfers/runner-transfer-resources";
import { runPreparation } from "../../../interface/runner-link/runner/worktree-start-operation-handlers";
import type { OperationHandlers } from "../../../interface/runner-link/runner-link-operations";
import type { ServerLinkPort } from "../../../ports/server-request-port";
import type { NodeRunnerMachinePorts } from "./node-runner-machine-ports";

type TransferRunnerInput = Pick<RunnerTransferDependencies, "live" | "checkoutReads"> & {
  terminals: RunnerTransferDependencies["terminals"] & WorktreeActionTerminals;
  link: Pick<ServerLinkPort, "journal">;
  machine: NodeRunnerMachinePorts &
    Pick<RunnerTransferDependencies, "locations" | "sessionFolders">;
  liveInputs: Pick<RunnerTransferDependencies, "readSessionRootRefs">;
  runnerId: string;
};

/** The operations and the streams that move tasks and sessions between runners. */
export const createTransferRunnerServices = ({
  link,
  machine,
  live,
  liveInputs,
  checkoutReads,
  terminals,
  runnerId,
}: TransferRunnerInput) => {
  const transferFolder = createTransferFolder();
  const transfer = createRunnerTransfers({
    readSessionRootRefs: liveInputs.readSessionRootRefs,
    filesystem: machine.filesystem,
    store: machine.store,
    locations: machine.locations,
    terminals,
    live,
    journal: link.journal,
    actions: createWorktreeActionRunner(terminals, runnerId),
    worktreeFiles: machine.worktreeFiles,
    hooks: createWorktreeHooks(machine.localTools.systemCommands, process.platform),
    checkoutReads,
    git: transferGit,
    folder: transferFolder,
    sessionFolders: machine.sessionFolders,
    digest: (data) => createHash("sha256").update(data).digest("hex"),
    files: ({ workspaceId }) =>
      transferFiles(
        machine.browser.configRoot,
        () => machine.workspaceTools.localAttachments.stageDirectory(),
        workspaceId,
      ),
  });
  const operations: OperationHandlers<typeof TRANSFER_OPERATIONS> = {
    "transfer.inspect": transfer.inspect,
    "transfer.capture": transfer.capture,
    "transfer.captureFolder": transfer.captureFolder,
    "transfer.prepareFolder": transfer.prepareFolder,
    "transfer.parts": transfer.parts,
    "transfer.prepare": (input, _signal, emit) => runPreparation(emit, transfer.prepare(input)),
    "transfer.ready": transfer.ready,
    "transfer.settle": transfer.settle,
  };
  return { operations, stream: createTransferStream(transfer.resources, transferFolder) };
};
