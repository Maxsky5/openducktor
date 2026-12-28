export type { NotificationBridge } from "@openducktor/frontend-core/platform/notification-bridge";
export { createDisabledAppUpdateBridge, type ShellBridge } from "./lib/shell-bridge";
export {
  bootstrapOpenDucktorShell,
  type OpenDucktorShellBootstrapOptions,
} from "./shell-bootstrap";
export { showOpenDucktorStartupFailure } from "./startup-splash/runtime";
