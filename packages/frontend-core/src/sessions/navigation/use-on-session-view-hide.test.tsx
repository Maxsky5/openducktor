import "../../test-support/dom-environment";
import { expect, mock, test } from "bun:test";
import { render } from "@testing-library/react";
import {
  Activity,
  type ReactElement,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import {
  SessionViewShownContext,
  SessionViewVisibilityBusContext,
  type SessionViewVisibilityBus,
  useOnSessionViewHide,
  useOnSessionViewShow,
  useSessionViewShownReader,
} from "./session-view-context";

function Harness({ onHide }: { onHide: () => void }): ReactElement {
  useOnSessionViewHide(onHide);
  return <p>kept content</p>;
}

function Shown({ isShown, children }: { isShown: boolean; children: ReactNode }): ReactElement {
  return <SessionViewShownContext value={isShown}>{children}</SessionViewShownContext>;
}

test("runs onHide when the session view hides and keeps the content mounted", () => {
  const onHide = mock(() => {});
  const view = render(
    <Shown isShown>
      <Harness onHide={onHide} />
    </Shown>,
  );
  const content = view.getByText("kept content");
  expect(onHide).toHaveBeenCalledTimes(0);

  view.rerender(
    <Shown isShown={false}>
      <Harness onHide={onHide} />
    </Shown>,
  );
  expect(onHide).toHaveBeenCalledTimes(1);
  expect(content.isConnected).toBe(true);

  view.rerender(
    <Shown isShown>
      <Harness onHide={onHide} />
    </Shown>,
  );
  expect(onHide).toHaveBeenCalledTimes(1);
  expect(view.getByText("kept content")).toBe(content);
});

test("runs onHide when the content unmounts", () => {
  const onHide = mock(() => {});
  const view = render(
    <Shown isShown>
      <Harness onHide={onHide} />
    </Shown>,
  );
  expect(onHide).toHaveBeenCalledTimes(0);

  view.unmount();
  expect(onHide).toHaveBeenCalledTimes(1);
});

test("skips onHide on unmount when onUnmount is false while still running on view hide", () => {
  const onHide = mock(() => {});
  function ControlledOverlay(): ReactElement {
    useOnSessionViewHide(onHide, { onUnmount: false });
    return <p>overlay</p>;
  }
  const view = render(
    <Shown isShown>
      <ControlledOverlay />
    </Shown>,
  );
  view.unmount();
  expect(onHide).toHaveBeenCalledTimes(0);

  const view2 = render(
    <Shown isShown>
      <ControlledOverlay />
    </Shown>,
  );
  view2.rerender(
    <Shown isShown={false}>
      <ControlledOverlay />
    </Shown>,
  );
  expect(onHide).toHaveBeenCalledTimes(1);
  view2.unmount();
  expect(onHide).toHaveBeenCalledTimes(1);
});

test("visibility bus notifies hide and show listeners without re-rendering subscribers", () => {
  const hideListeners = new Set<() => void>();
  const showListeners = new Set<() => void>();
  let shown = true;
  const bus: SessionViewVisibilityBus = {
    isShown: () => shown,
    subscribeHide: (listener) => {
      hideListeners.add(listener);
      return () => hideListeners.delete(listener);
    },
    subscribeShow: (listener) => {
      showListeners.add(listener);
      return () => showListeners.delete(listener);
    },
  };
  const onHide = mock(() => {});
  const onShow = mock(() => {});
  let renders = 0;
  function Subscriber(): ReactElement {
    renders += 1;
    useOnSessionViewHide(onHide, { onUnmount: false });
    useOnSessionViewShow(onShow);
    return <p>bus subscriber</p>;
  }
  const view = render(
    <SessionViewVisibilityBusContext value={bus}>
      <Subscriber />
    </SessionViewVisibilityBusContext>,
  );
  expect(renders).toBe(1);

  shown = false;
  for (const listener of hideListeners) listener();
  expect(onHide).toHaveBeenCalledTimes(1);
  expect(renders).toBe(1);

  shown = true;
  for (const listener of showListeners) listener();
  expect(onShow).toHaveBeenCalledTimes(1);
  expect(renders).toBe(1);

  view.unmount();
  expect(onHide).toHaveBeenCalledTimes(1);
});

test("useSessionViewShownReader keeps function identity stable across re-renders", () => {
  const readers: Array<() => boolean> = [];
  function Reader({ tick }: { tick: number }): ReactElement {
    readers.push(useSessionViewShownReader());
    return <p>{tick}</p>;
  }
  const view = render(<Reader tick={1} />);
  view.rerender(<Reader tick={2} />);
  expect(readers).toHaveLength(2);
  expect(readers[1]).toBe(readers[0]);
  expect(readers[0]!()).toBe(true);
  view.unmount();
});

test("Activity hide fires default onHide once on hide without replaying on reveal, while onUnmount: false replays once on reveal", () => {
  const events: string[] = [];

  function ActivityHost({
    isActive,
    children,
  }: {
    isActive: boolean;
    children: ReactNode;
  }): ReactElement {
    const isActiveRef = useRef(isActive);
    const hideVersionRef = useRef(0);
    const hideListenersRef = useRef(new Set<() => void>());
    const showListenersRef = useRef(new Set<() => void>());
    const bus = useMemo<SessionViewVisibilityBus>(
      () => ({
        isShown: () => isActiveRef.current,
        hideVersion: () => hideVersionRef.current,
        subscribeHide: (listener) => {
          hideListenersRef.current.add(listener);
          return () => hideListenersRef.current.delete(listener);
        },
        subscribeShow: (listener) => {
          showListenersRef.current.add(listener);
          return () => showListenersRef.current.delete(listener);
        },
      }),
      [],
    );
    useLayoutEffect(() => {
      const wasActive = isActiveRef.current;
      isActiveRef.current = isActive;
      if (wasActive && !isActive) {
        hideVersionRef.current += 1;
        for (const listener of hideListenersRef.current) listener();
      } else if (!wasActive && isActive) {
        for (const listener of showListenersRef.current) listener();
      }
    }, [isActive]);

    return (
      <SessionViewVisibilityBusContext value={bus}>
        <Activity mode={isActive ? "visible" : "hidden"}>{children}</Activity>
      </SessionViewVisibilityBusContext>
    );
  }

  function Subscribers(): ReactElement {
    useOnSessionViewHide(() => events.push("default"));
    useOnSessionViewHide(() => events.push("overlay"), { onUnmount: false });
    return <p>kept activity</p>;
  }

  const view = render(
    <ActivityHost isActive>
      <Subscribers />
    </ActivityHost>,
  );
  expect(events).toEqual([]);

  events.push("--hide");
  view.rerender(
    <ActivityHost isActive={false}>
      <Subscribers />
    </ActivityHost>,
  );
  expect(events).toEqual(["--hide", "default"]);

  events.push("--show");
  view.rerender(
    <ActivityHost isActive>
      <Subscribers />
    </ActivityHost>,
  );
  expect(events).toEqual(["--hide", "default", "--show", "overlay"]);

  events.push("--hide2");
  view.rerender(
    <ActivityHost isActive={false}>
      <Subscribers />
    </ActivityHost>,
  );
  expect(events).toEqual(["--hide", "default", "--show", "overlay", "--hide2", "default"]);

  events.push("--show2");
  view.rerender(
    <ActivityHost isActive>
      <Subscribers />
    </ActivityHost>,
  );
  expect(events).toEqual([
    "--hide",
    "default",
    "--show",
    "overlay",
    "--hide2",
    "default",
    "--show2",
    "overlay",
  ]);
  view.unmount();
});
