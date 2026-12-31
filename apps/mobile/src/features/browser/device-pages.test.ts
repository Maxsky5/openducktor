import { expect, test } from "bun:test";
import { deviceAddress, deviceDevPages } from "./device-pages";

test("personal browsing accepts web addresses, with or without a scheme", () => {
  expect(deviceAddress("docs.example.org/guide?q=hello")).toBe(
    "https://docs.example.org/guide?q=hello",
  );
  expect(deviceAddress("0.0.0.0:4173/demo")).toBe("http://127.0.0.1:4173/demo");
  expect(deviceAddress("file:///private")).toBeNull();
  expect(deviceAddress("http://user:password@localhost")).toBeNull();
});

test("device shortcuts keep distinct dev paths and omit unrelated runner pages", () => {
  const urls = [
    "about:blank",
    "https://external.test",
    "http://127.0.0.1:3000/",
    "http://127.0.0.1:3000/topic#one",
    "http://user@localhost:3001/",
  ];
  expect(
    deviceDevPages(
      urls.map((url) => ({ url })),
      ["http://0.0.0.0:3000/", "http://[::1]:4000/"],
    ),
  ).toEqual(["http://127.0.0.1:3000/", "http://127.0.0.1:3000/topic#one", "http://[::1]:4000/"]);
});
