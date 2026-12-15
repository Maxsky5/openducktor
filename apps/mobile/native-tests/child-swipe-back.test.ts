import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const [, , session, ...targets] = process.argv;
const ios = targets[0] === "--ios";
if (ios) targets.shift();
assert(session && targets.length, "Pass an agent-device session and at least one child title.");
const backLabel = ios ? "Back" : "Navigate up";
const scroll = targets[0] === "--scroll";

type Snapshot = {
  appBundleId: string;
  viewport: { width: number; height: number };
  nodes: {
    hittable?: boolean;
    kind: string;
    label?: string;
    ref: string;
    rect: { x: number; y: number; width: number; height: number };
  }[];
};

const run = (...args: string[]) =>
  execFileSync("agent-device", [...args, "--session", session], {
    encoding: "utf8",
    timeout: 15_000,
  });

function screen(): Snapshot {
  // Only the raw iOS tree tracks the moving text inside a scroll area. It duplicates buttons.
  const { data } = JSON.parse(run("snapshot", "-i", ...(ios && scroll ? ["--raw"] : []), "--json"));
  assert.equal(data.appBundleId, "com.openducktor.mobile");
  return data;
}

function findOne(view: Snapshot, kind: string, prefix: string) {
  const matches = view.nodes.filter(
    (node) =>
      node.kind === kind &&
      node.label?.startsWith(prefix) &&
      (kind !== "button" || node.hittable !== false),
  );
  const [first, ...others] = matches;
  const hint = `Show one ${kind} that starts with ${prefix}.`;
  assert(first, hint);
  // XCTest can expose a native view and its content at the same bounds.
  for (const other of others) assert.deepEqual(other.rect, first.rect, hint);
  return first;
}

const card = (view: Snapshot, title: string) => findOne(view, "button", `${title}, `);

function checkHeader(view: Snapshot, title: string | undefined) {
  assert(
    view.nodes.some((node) => node.kind === "button" && node.label === backLabel),
    "The session route closed.",
  );
  const details = view.nodes.find((node) => node.label === "Run details");
  if (!title) {
    assert(!details, "The child header stayed open.");
    return;
  }
  assert(details, "Missing Run details.");
  const header = findOne(view, ios ? "other" : "group", `${title}, `);
  if (ios) {
    assert(header.rect.x + header.rect.width <= details.rect.x, "The title covers Run details.");
  }
}

const start = screen();
const { width, height } = ios
  ? start.nodes.find((node) => node.kind === "application")!.rect
  : start.viewport;
function pan(fraction: number, rowY?: number, duration = 600) {
  const fromEdge = ios && rowY === undefined;
  run(
    "gesture",
    "pan",
    String(fromEdge ? 2 : Math.round(width * (fraction < 0 ? 0.9 : 0.1))),
    String(Math.round(rowY ?? height / 2)),
    String(Math.round(width * fraction)),
    "0",
    String(duration),
  );
  run("wait", "stable", "400", "5000");
  return screen();
}

function checkScroll(title: string, marker: string) {
  const bounds = (view: Snapshot) => {
    checkHeader(view, title);
    return findOne(view, "text", marker).rect;
  };
  const before = bounds(start);
  const y = before.y + before.height / 2;
  const shifted = bounds(pan(-0.67, y));
  assert(shifted.x < before.x || shifted.width < before.width, `${marker} did not scroll.`);
  assert.deepEqual(bounds(pan(0.67, y, 230)), before, `${marker} lost its position.`);
}

function checkReturn(parent: Snapshot, back: (title: string) => Snapshot) {
  checkHeader(parent, undefined);
  let current = parent;
  for (const title of targets) {
    run("press", `@${card(current, title).ref}`, "--settle");
    current = screen();
    checkHeader(current, title);
  }
  for (let index = targets.length - 1; index >= 0; index--) {
    current = back(targets[index]!);
    checkHeader(current, targets[index - 1]);
  }
  const first = targets[0]!;
  assert.equal(
    card(current, first).rect.y,
    card(parent, first).rect.y,
    "The parent lost its position.",
  );
  return current;
}

if (scroll) {
  const [, title, ...markers] = targets;
  assert(title && markers.length, "Pass the open child title and at least one text marker.");
  for (const marker of markers) checkScroll(title, marker);
} else {
  const parent = checkReturn(start, (title) => {
    checkHeader(pan(0.13), title);
    return pan(0.67);
  });
  if (ios) {
    checkReturn(parent, () => {
      run("press", 'role=button label="Back" hittable=true', "--settle");
      return screen();
    });
  }
}
