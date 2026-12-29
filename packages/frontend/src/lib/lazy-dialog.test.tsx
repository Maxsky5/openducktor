import { expect, mock, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { lazyDialog } from "./lazy-dialog";

const TestDialog = ({ title }: { title: string }) => <h1>{title}</h1>;

test("a preloaded dialog shows in its first render and loads its chunk once", async () => {
  const load = mock(async () => TestDialog);
  const { Dialog, preload } = lazyDialog(load);
  await preload();
  await preload();
  const view = render(<Dialog title="Settings" />);
  expect(view.container.textContent).toBe("Settings");
  expect(load).toHaveBeenCalledTimes(1);
  view.unmount();
});

test("a dialog loads on its first open when its preload failed, and keeps that instance", async () => {
  let online = false;
  const mounts = mock(() => {});
  const Mounted = ({ title }: { title: string }) => <h1 ref={mounts}>{title}</h1>;
  const { Dialog, preload } = lazyDialog(async () => {
    if (!online) throw new Error("offline");
    return Mounted;
  });
  await expect(preload()).rejects.toThrow("offline");
  online = true;
  const view = await act(async () => render(<Dialog title="Settings" />));
  await preload();
  view.rerender(<Dialog title="Runners" />);
  expect(view.container.textContent).toBe("Runners");
  expect(mounts).toHaveBeenCalledTimes(1);
  view.unmount();
});
