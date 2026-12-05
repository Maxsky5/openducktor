import { type ComponentRef, createContext, createRef, type ReactElement, use } from "react";
import type { View } from "react-native";
import { createStore } from "zustand";

type OpenPopover = { id: string; card: ReactElement; close: () => void };

export function createAndroidPopoverWindow() {
  return {
    state: createStore<OpenPopover | null>(() => null),
    boundsRef: createRef<ComponentRef<typeof View>>(),
  };
}

export type AndroidPopoverWindow = ReturnType<typeof createAndroidPopoverWindow>;

export const PopoverWindowContext = createContext<AndroidPopoverWindow | null>(null);

export const useAndroidPopoverWindow = (): AndroidPopoverWindow | null => use(PopoverWindowContext);

export function closeAndroidPopover(window: AndroidPopoverWindow): boolean {
  const popover = window.state.getState();
  popover?.close();
  return popover !== null;
}
