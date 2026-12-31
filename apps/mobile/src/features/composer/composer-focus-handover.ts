import { useNavigation } from "expo-router/react-navigation";
import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { useEffect, useState } from "react";
import { runAfterTransition } from "@/navigation/after-transition";

/** The session whose new chat had the focus in its text field when the session took its place. */
let focusedSessionKey: string | null = null;

/** Gives the focus of the new chat to the composer of its session, so the user can go on typing. */
export const handOverComposerFocus = (sessionKey: string): void => {
  focusedSessionKey = sessionKey;
};

/**
 * Turns true in the composer that takes the focus of a new chat. Android gives no focus to a field
 * before its screen shows.
 */
export const useTakesComposerFocus = (sessionKey: string): boolean => {
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const [takesFocus, setTakesFocus] = useState(false);
  useEffect(() => {
    if (focusedSessionKey !== sessionKey) return;
    focusedSessionKey = null;
    return runAfterTransition(navigation, () => setTakesFocus(true));
  }, [navigation, sessionKey]);
  return takesFocus;
};
