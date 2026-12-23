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
