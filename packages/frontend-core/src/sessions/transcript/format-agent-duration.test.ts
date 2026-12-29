import { expect, test } from "bun:test";
import { formatAgentDuration } from "./format-agent-duration";

test.each([
  [42, "42ms"],
  [4_250, "4.3s"],
  [60_000, "1m"],
  [95_000, "1m35s"],
  [3_600_000, "1h"],
  [3_605_000, "1h5s"],
  [3_660_000, "1h1m"],
  [3_661_000, "1h1m1s"],
])("formats %d ms as %s", (durationMs, expected) => {
  expect(formatAgentDuration(durationMs)).toBe(expected);
});
