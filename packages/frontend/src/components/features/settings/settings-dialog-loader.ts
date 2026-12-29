import { lazyDialog } from "@/lib/lazy-dialog";

export const { Dialog: SettingsDialog, preload: preloadSettingsDialog } = lazyDialog(() =>
  import("./settings-dialog").then((module) => module.SettingsDialog),
);
