/** Longer than the native push, so the timer runs only for a screen that shows without a slide. */
const NO_TRANSITION_MS = 400;

type TransitionNavigation = {
  addListener: (
    type: "transitionEnd",
    listener: (event: { data: { closing: boolean } }) => void,
  ) => () => void;
};

/**
 * Runs `task` once the opening slide of the screen has ended, so the renders of the task cannot
 * hold back the slide. A screen that shows without a slide, such as after a sheet above it closes,
 * sends no `transitionEnd` event, so the task then runs after a short wait. The returned function
 * cancels the task.
 */
export const runAfterTransition = (
  navigation: TransitionNavigation,
  task: () => void,
): (() => void) => {
  const cancel = () => {
    clearTimeout(timer);
    unsubscribe();
  };
  const finish = () => {
    cancel();
    task();
  };
  const timer = setTimeout(finish, NO_TRANSITION_MS);
  const unsubscribe = navigation.addListener("transitionEnd", (event) => {
    if (!event.data.closing) finish();
  });
  return cancel;
};

/**
 * A native sheet slides for about 300 ms. The screen behind it needs the rest of that time to
 * render, so its motion starts as the sheet leaves.
 */
const SHEET_CLOSE_WAIT_MS = 250;

/**
 * Runs `task` when a sheet that closes now has left, for a task that moves the screen behind it. The
 * motion then plays in full view. A closed route gets no event for the end of its slide. With
 * reduced motion, nothing moves, so the task runs at once.
 */
export const runAfterSheetClose = (reducedMotion: boolean, task: () => void): void => {
  if (reducedMotion) task();
  else setTimeout(task, SHEET_CLOSE_WAIT_MS);
};
