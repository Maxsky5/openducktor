// The easing curves of the mobile app, for the steps of the phone replicas. The app gives its
// curves as cubic Bézier curves: `motion.easeOut` of apps/mobile/src/theme/tokens.ts, the glide of
// a tool run that folds in transcript-chat-list.tsx of apps/mobile/src/features/session/transcript,
// and the slides of the native stack in apps/mobile/plugins/with-android-stack-fades.js.
import type { AppCurve } from "../../motion/gsap";

/** `motion.easeOut`, cubic-bezier(0.23, 1, 0.32, 1): a fast start and a long, soft end. */
export const APP_EASE_OUT: AppCurve = "mobile-ease-out";

/** FOLD_TIMING of transcript-chat-list.tsx, cubic-bezier(0.4, 0, 0.2, 1): it starts and ends gently. */
export const FOLD_GLIDE: AppCurve = "mobile-fold-glide";

/** OPEN_EASE of with-android-stack-fades.js, cubic-bezier(0.33, 1, 0.68, 1): a cubic ease out. */
export const SLIDE_OPEN_EASE = "power2.out";

/**
 * CLOSE_EASE of with-android-stack-fades.js, cubic-bezier(0.2, 0, 0.2, 1). CustomEase reads the
 * control points from the name of the ease.
 */
export const SLIDE_CLOSE_EASE = "0.2,0,0.2,1";
