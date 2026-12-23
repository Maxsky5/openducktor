import { expect, test } from "bun:test";
import { createListMotion } from "./list-motion";

test("a drag that ends at rest puts the list at rest before the momentum ends", () => {
  const motion = createListMotion();
  motion.dragStarted();
  expect(motion.isMoving()).toBe(true);
  motion.dragEnded(0);
  expect(motion.isMoving()).toBe(false);
});

test("a fling moves the list until its momentum ends", () => {
  const motion = createListMotion();
  motion.dragStarted();
  motion.dragEnded(-1.4);
  expect(motion.isMoving()).toBe(true);
  motion.momentumEnded();
  expect(motion.isMoving()).toBe(false);
});

test("a touch that stops a fling keeps the list moving until the finger lifts", () => {
  const motion = createListMotion();
  motion.dragStarted();
  motion.dragEnded(2);
  // Android starts a drag on the touch that stops the fling, and drops the momentum end.
  motion.dragStarted();
  expect(motion.isMoving()).toBe(true);
  motion.dragEnded(0);
  expect(motion.isMoving()).toBe(false);
  motion.momentumEnded();
  expect(motion.isMoving()).toBe(false);
});
