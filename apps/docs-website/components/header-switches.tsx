"use client";
import { AppearanceSwitch } from "./appearance";
import { MotionControl } from "./motion-control";

/** The animation and appearance buttons at the end of the header. */
export function HeaderSwitches() {
  return (
    <>
      <MotionControl />
      <AppearanceSwitch />
    </>
  );
}
