import { expect, test } from "bun:test";
import { withNoProxyEntry } from "./loopback-no-proxy";

test.each([
  [{}, ["127.0.0.1", "127.0.0.1"]],
  [{ NO_PROXY: "a.example" }, ["a.example,127.0.0.1", "a.example,127.0.0.1"]],
  [{ NO_PROXY: "", no_proxy: "b.example" }, ["b.example,127.0.0.1", "b.example,127.0.0.1"]],
  [
    { NO_PROXY: "a.example", no_proxy: "b.example" },
    ["a.example,127.0.0.1", "b.example,127.0.0.1"],
  ],
])("adds the entry to the lists of %p under both names", (env, extended) => {
  expect(Object.values(withNoProxyEntry(env, "127.0.0.1"))).toEqual(extended);
});
