export const modes = {
  device: {
    value: "device",
    label: "This device",
    detail: "Agents can’t see this page or use your sign-ins.",
  },
  runner: {
    value: "runner",
    label: "Workspace",
    detail: "Use this tab across devices or share it with an agent.",
  },
} as const;
export type BrowserMode = keyof typeof modes;
export const browserOptions = [modes.device, modes.runner];
