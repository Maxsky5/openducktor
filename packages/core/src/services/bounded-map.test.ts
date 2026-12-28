import { expect, test } from "bun:test";
import { setBoundedMapEntry } from "./bounded-map";

test("keeps the newest entries, and a written entry becomes the newest", () => {
  const map = new Map([
    ["a", 1],
    ["b", 2],
  ]);
  setBoundedMapEntry(map, "a", 3, 2);
  setBoundedMapEntry(map, "c", 4, 2);
  expect([...map]).toEqual([
    ["a", 3],
    ["c", 4],
  ]);
});
