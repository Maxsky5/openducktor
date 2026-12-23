import { type NativeStackNavigationProp, useNavigation } from "expo-router";
import { useRoute } from "expo-router/react-navigation";
import {
  createContext,
  type PropsWithChildren,
  type ReactElement,
  use,
  useEffect,
  useState,
} from "react";
import { runAfterTransition } from "./after-transition";

type Opening = { ended: Promise<void>; end: () => void };

const createOpening = (): Opening => {
  let end = (): void => {};
  const ended = new Promise<void>((resolve) => {
    end = resolve;
  });
  return { ended, end };
};

const SettledContext = createContext<boolean | null>(null);
const OpeningContext = createContext<Promise<void> | null>(null);

/**
 * Tells the views of a screen when its opening slide has ended. A view that mounts later, such as
 * the transcript of another session in the same screen, is settled from its first render. A
 * preloaded screen waits for its push.
 */
export function ScreenSettledProvider({ children }: PropsWithChildren): ReactElement {
  const navigation = useNavigation<NativeStackNavigationProp<ReactNavigation.RootParamList>>();
  const { isPreloaded } = useRoute();
  const [opening] = useState(createOpening);
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (isPreloaded || settled) return;
    return runAfterTransition(navigation, () => {
      setSettled(true);
      opening.end();
    });
  }, [isPreloaded, navigation, opening, settled]);
  return (
    <OpeningContext value={opening.ended}>
      <SettledContext value={settled}>{children}</SettledContext>
    </OpeningContext>
  );
}

/** True once the opening slide of the screen has ended. */
export const useScreenSettled = (): boolean => {
  const settled = use(SettledContext);
  if (settled === null) throw new Error("useScreenSettled needs a ScreenSettledProvider above it.");
  return settled;
};

/** Resolves when the opening slide of the screen has ended. Its readers do not render again. */
export const useScreenOpening = (): Promise<void> => {
  const opening = use(OpeningContext);
  if (opening === null) {
    throw new Error("useScreenOpening needs a ScreenSettledProvider above it.");
  }
  return opening;
};
