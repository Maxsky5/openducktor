import { createRequire } from "node:module";
import path from "node:path";

/** One live process. `identity` is unique for the process instance while the system runs. */
export type NativeProcess = {
  pid: number;
  parentPid: number;
  identity: string;
  name: string;
  cwd?: string;
  executable?: string;
  arguments?: string[];
  /** The reason when the system denied a read of the directory, executable, or arguments. */
  issue?: string;
};

export type NativeProcessTarget = { pid: number; identity: string };

export type NativeListener = { address: string; port: number };

export type NativeInspection = {
  pid: number;
  identity: string;
  live: boolean;
  /** Absent when the listener read failed. `listenerIssue` gives the reason. */
  listeners?: NativeListener[];
  listenerIssue?: string;
  canStop: boolean;
};

export type NativeStandardInput = {
  pid: number;
  identity: string;
  live: boolean;
  /** `pipe` for a pipe or a socket. Absent when the process has no input or the read failed. */
  kind?: "pipe" | "other";
  /** The PID that serves the input pipe, on Windows only. */
  serverPid?: number;
  issue?: string;
};

export type NativeStopRequest = {
  pid: number;
  identity: string;
  evidenceKind: "cwd" | "executable";
  evidencePath: string;
  timeoutMs: number;
  /** Allows a PID signal on a system without instance-bound signals. */
  allowPidSignal: boolean;
};

export type NativeStopOutcome = {
  kind:
    | "stopped"
    | "already_exited"
    | "changed"
    | "denied"
    | "failed"
    | "acknowledgment_required"
    | "still_running"
    | "unconfirmed";
  message?: string;
};

/** A box in device-independent pixels from the top-left corner of a window content view. */
export type NativePageHitRect = { x: number; y: number; width: number; height: number };

/** A browser page view and the part of it that the user sees. */
export type NativePageHitClip = { page: NativePageHitRect; visible: NativePageHitRect };

/** One system fact, or the reason why the system did not report it. */
export type NativeFact<Value> =
  | { value: Value; error?: undefined }
  | { error: string; value?: undefined };

export type NativeMachineLoad = {
  /** The time of all processors since the system started, in units of the system. */
  cpuTicks: NativeFact<{ busy: number; total: number }>;
  /** `availableBytes` includes what the system can reclaim at once, such as its file cache. */
  memory: NativeFact<{ totalBytes: number; availableBytes: number }>;
  memoryPressure: NativeFact<
    /** The percentage of the last 10 seconds in which all active processes waited for memory. */
    | { source: "linux_psi"; fullAvg10: number }
    /** 1 for normal, 2 for warning, and 4 for critical. */
    | { source: "macos_level"; level: number }
    /** The memory that Windows can still commit. */
    | { source: "windows_commit"; availableCommitBytes: number }
  >;
};

/** The volume that holds a folder, with the space that the host account can use. */
export type NativeVolume = { id: string; name: string; freeBytes: number; totalBytes: number };

/** The functions of the native module. It omits object fields that have no value. */
export type ProcessNativeModule = {
  listProcesses(): Promise<NativeProcess[]>;
  inspectProcesses(targets: NativeProcessTarget[]): Promise<NativeInspection[]>;
  stopProcess(request: NativeStopRequest): Promise<NativeStopOutcome>;
  /** Reads what the standard input of each instance reads from. */
  readStandardInputs(targets: NativeProcessTarget[]): Promise<NativeStandardInput[]>;
  stopMode(): "instance" | "pid";
  readMachineLoad(): Promise<NativeMachineLoad>;
  /**
   * Null when the folder does not exist. Each read has its own thread, so a disk that does not
   * answer only delays its own promise.
   */
  readVolume(path: string): Promise<NativeVolume | null>;
  /** The mount folders of the Windows drives in WSL, or null on any other system. */
  listWslDrives(): Promise<string[] | null>;
  /** Opens a URL or a file with `ShellExecuteExW`. It fails on other systems. */
  openUrl(url: string): Promise<void>;
  /** Shows a file selected in File Explorer with `SHOpenFolderAndSelectItems`. Windows only. */
  revealPath(path: string): Promise<void>;
  /**
   * Sends each pointer event at a hidden part of a page view to the views below it. It takes the
   * `getNativeWindowHandle()` buffer of an Electron window and all its page views. It fails on
   * systems other than macOS, where Chromium clips page views itself.
   */
  setPageHitClips(windowHandle: Buffer, clips: NativePageHitClip[]): void;
};

/** The file name of the module for this platform and architecture. */
export const processNativeFileName = (
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): string => `process-native.${platform}-${arch}.node`;

/** The directory where `bun run build` writes the module in a workspace checkout. */
export const workspaceProcessNativeDirectory = (): string =>
  path.join(import.meta.dirname, "..", "native");

/** Loads the module from a directory that holds the file of `processNativeFileName`. */
export const loadProcessNative = (directory: string): ProcessNativeModule => {
  const require = createRequire(import.meta.url);
  // SAFETY: The file is the module that `src/lib.rs` builds, and `ProcessNativeModule` lists its exports.
  return require(path.join(directory, processNativeFileName())) as ProcessNativeModule;
};
