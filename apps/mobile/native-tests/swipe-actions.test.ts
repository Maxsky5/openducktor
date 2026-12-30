import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [, , session, action] = process.argv;
assert(session, "Pass an agent-device session with the swipe action visible.");

assert(action === "Snooze" || action === "Archive", "Pass Snooze or Archive.");

const device = (...args: string[]) =>
  execFileSync("agent-device", [...args, "--session", session, "--json"], {
    encoding: "utf8",
    timeout: 15_000,
  });

const button = (label: string) => {
  const selector = `role=button label="${label}"`;
  const { data } = JSON.parse(device("get", "attrs", selector));
  const rect: { x: number; y: number; width: number; height: number } = data.node.rect;
  return { selector, ...rect };
};

const shortcut = button(action);
const row = button(`Close ${action}`);
// Native layout can round the edges of adjacent views to different pixels.
assert(Math.abs(shortcut.y - row.y) <= 1, `${action} must start at the top of the session.`);
assert(
  Math.abs(shortcut.y + shortcut.height - (row.y + row.height)) <= 1,
  `${action} must reach the bottom of the session.`,
);

if (action === "Snooze") {
  device("press", shortcut.selector, "--settle");
  const header = button("Back, Snooze session");
  const center = shortcut.x + shortcut.width / 2;
  assert(
    header.x <= center && center <= header.x + header.width,
    "The snooze menu must open directly above or below the swipe button.",
  );
}
