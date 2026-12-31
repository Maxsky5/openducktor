import type { NativeStackNavigationProp } from "expo-router/native-stack";
import { useNavigation } from "expo-router/react-navigation";
import { type ComponentRef, type RefObject, useEffect, useLayoutEffect, useState } from "react";
import { findNodeHandle, Platform, type TextInput } from "react-native";
import { runAfterTransition } from "@/navigation/after-transition";
import { holdFocus } from "../../../modules/openducktor-keyboard";

/** The session whose new chat had the focus in its text field when the session took its place. */
let focusedSessionKey: string | null = null;

/** Gives the focus of the new chat to the composer of its session, so the user can go on typing. */
export const handOverComposerFocus = (sessionKey: string): void => {
  focusedSessionKey = sessionKey;
};

/** True in the first render of the session that takes the focus of its new chat. */
export const takesComposerFocus = (sessionKey: string): boolean => focusedSessionKey === sessionKey;

/**
 * Keeps the keyboard open when this field gives its focus to the composer of its session. React
 * Native blurs a focused field that unmounts, and the blur closes the keyboard. The cleanup of this
 * effect runs before the one of the text input inside.
 */
export const useKeepsKeyboardOnHandover = (
  input: RefObject<ComponentRef<typeof TextInput> | null>,
): void => {
  useLayoutEffect(() => {
    const field = input.current;
    const viewTag = findNodeHandle(field);
    return () => {
      if (!field || viewTag === null || viewTag === undefined) return;
      if (focusedSessionKey === null) return;
      if (Platform.OS === "ios") void holdFocus(viewTag);
      field.blur = () => {};
    };
  }, [input]);
};

/**
 * True when the composer of a session must take the focus of its new chat. Android takes it before
 * the first frame. iOS takes it after the transition of the screen, and a hidden copy of the old
 * field keeps the keyboard until then.
 */
export const useTakesComposerFocus = (sessionKey: string): boolean => {
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const [takesOver] = useState(() => takesComposerFocus(sessionKey));
  const [screenReady, setScreenReady] = useState(Platform.OS === "android");
  useEffect(() => {
    if (!takesOver) return;
    focusedSessionKey = null;
    if (!screenReady) return runAfterTransition(navigation, () => setScreenReady(true));
  }, [navigation, screenReady, takesOver]);
  return takesOver && screenReady;
};
