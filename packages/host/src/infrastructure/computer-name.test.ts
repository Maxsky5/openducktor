import { expect, test } from "bun:test";
import { computerName } from "./computer-name";

test.each([
  ["Studio-Mac.local", "Studio-Mac"],
  ["builder", "builder"],
  ["192.168.1.12", "This computer"],
  ["localhost.localdomain", "This computer"],
  ["", "This computer"],
])("names a computer with the host name %p %p", (host, name) => {
  expect(computerName("This computer", host)).toBe(name);
});
