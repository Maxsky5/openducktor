import { StackActions } from "expo-router/react-navigation";

type PopAction = ReturnType<typeof StackActions.pop>;

/**
 * Closes the current screen or sheet in the event that asks for it. `goBack` and `router.back` go
 * through the routing queue of Expo Router, which adds a render and a scan of the whole tree before
 * the screen can close.
 */
export const closeScreen = (navigation: { dispatchSync: (action: PopAction) => void }): void => {
  navigation.dispatchSync(StackActions.pop());
};

/**
 * The time that a native sheet takes to leave the screen. A closed route gets no event for the end
 * of its slide.
 */
const SHEET_SLIDE_MS = 250;

/**
 * Closes the current sheet, then runs `task` when the sheet has left. Use it for a task that moves
 * the screen behind the sheet, so the motion plays in full view.
 */
export const closeSheetThen = (
  navigation: Parameters<typeof closeScreen>[0],
  task: () => void,
): void => {
  closeScreen(navigation);
  setTimeout(task, SHEET_SLIDE_MS);
};
