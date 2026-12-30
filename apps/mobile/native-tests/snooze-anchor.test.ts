import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const session = process.argv[2];
assert(session, "Pass an agent-device session with the swipe action visible.");

const device = (...args: string[]) =>
  execFileSync("agent-device", [...args, "--session", session, "--json"], {
    encoding: "utf8",
    timeout: 15_000,
  });

const button = (label: string) => {
  const selector = `role=button label="${label}"`;
  const { data } = JSON.parse(device("get", "attrs", selector));
  const rect: { x: number; width: number } = data.node.rect;
  return { selector, ...rect };
};

const snooze = button("Snooze");
device("press", snooze.selector, "--settle");
const header = button("Back, Snooze session");
const center = snooze.x + snooze.width / 2;
assert(
  header.x <= center && center <= header.x + header.width,
  "The snooze menu must open directly above or below the swipe button.",
);
