import { Effect } from "effect";
import type {
  HostDependencyErrorAggregate,
  HostOperationErrorAggregate,
} from "../../effect/host-errors";
import type { ProcessInspectorPort } from "../../ports/process-inspector-port";
import { callNative, type ProcessNativeLoader } from "./process-native-module";

export const createNativeProcessInspector = (load: ProcessNativeLoader): ProcessInspectorPort => ({
  listProcesses: () => callNative(load, "processes.list", (module) => module.listProcesses()),
  inspectProcesses: (targets) =>
    callNative(load, "processes.inspect", (module) => module.inspectProcesses([...targets])),
  stopMode: () => load.pipe(Effect.map((module) => module.stopMode())),
  stopProcess: (request) =>
    callNative(load, "processes.stop", (module) => module.stopProcess(request)),
  readStandardInputs: (targets) =>
    callNative(load, "processes.readStandardInputs", (module) =>
      module.readStandardInputs([...targets]),
    ),
});

/** Opens a URL or a file with `ShellExecuteExW`, which reports a failure that `explorer.exe` hides. */
export const createWindowsShellOpener =
  (load: ProcessNativeLoader) =>
  (
    target: string,
  ): Effect.Effect<void, HostDependencyErrorAggregate | HostOperationErrorAggregate> =>
    callNative(load, "openInTools.shellOpen", (module) => module.openUrl(target));

/** Shows a file selected in File Explorer with `SHOpenFolderAndSelectItems`, which reports a failure. */
export const createWindowsFileRevealer =
  (load: ProcessNativeLoader) =>
  (path: string): Effect.Effect<void, HostDependencyErrorAggregate | HostOperationErrorAggregate> =>
    callNative(load, "openInTools.revealFile", (module) => module.revealPath(path));
