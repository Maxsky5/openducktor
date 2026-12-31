import { afterEach, expect, spyOn, test } from "bun:test";
import { renderHook } from "@testing-library/react";
import { useFileUrl } from "./use-file-url";

let next = 0;
const create = spyOn(URL, "createObjectURL");
const revoke = spyOn(URL, "revokeObjectURL");
const nextTask = () => new Promise((resolve) => setTimeout(resolve));

afterEach(() => {
  create.mockReset();
  revoke.mockReset();
});

test("an element that takes the place of another one keeps the URL of the file", async () => {
  create.mockImplementation(() => `blob:${++next}`);
  revoke.mockImplementation(() => {});
  const file = new File(["a"], "a.png");

  const first = renderHook(() => useFileUrl(file));
  const src = first.result.current;
  first.unmount();
  const second = renderHook(() => useFileUrl(file));
  await nextTask();
  expect(second.result.current).toBe(src);
  expect(revoke).not.toHaveBeenCalled();

  second.unmount();
  await nextTask();
  expect(revoke).toHaveBeenCalledWith(src!);
});
