import { createCachedLoader } from "@/lib/lazy-view";

/**
 * The tour dialog. Most users see the tour once, so its slides, its scenes, and its styles load in
 * their own chunks. The load ends when the dialog and the tour scenes are ready, so the first
 * render of the dialog shows each scene, not its empty fallback.
 */
export const featureTourDialogLoader = createCachedLoader("feature tour", async () => {
  const [dialog] = await Promise.all([
    import("./feature-tour-dialog"),
    import("@openducktor/product-scenes/react/tour").then(({ preloadTourScenes }) =>
      preloadTourScenes(),
    ),
  ]);
  return { default: dialog.FeatureTourDialog };
});
