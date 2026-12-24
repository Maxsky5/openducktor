import { afterEach, describe, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { useEndReadFailureDismissal } from "./read-failure-dismissals";
import { ReadFailureNotice } from "./read-failure-notice";

type ReadState = { text: string | null; isReading?: boolean; isShown?: boolean };

/** The owner of one read. Its notice can hide, for example with a tab, while the owner stays. */
function ReadOwner({
  scope,
  text,
  isReading = false,
  isShown = true,
}: ReadState & { scope: string }): ReactElement {
  useEndReadFailureDismissal({ scope, read: "local", text, isReading });
  return (
    <>
      {isShown && text !== null ? (
        <ReadFailureNotice scope={scope} read="local" text={text} />
      ) : null}
    </>
  );
}

const failure = "fatal: index.lock exists";

/** Shows a failure and dismisses it. */
const renderDismissed = (scope: string) => {
  const view = render(<ReadOwner scope={scope} text={failure} />);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByText(failure)).toBeNull();
  return {
    ...view,
    show: (state: ReadState) => view.rerender(<ReadOwner scope={scope} {...state} />),
  };
};

afterEach(cleanup);

describe("ReadFailureNotice", () => {
  test("shows an equal failure again after the read recovered", () => {
    const { show } = renderDismissed("recovered");
    show({ text: null });
    show({ text: failure });
    expect(screen.getByText(failure)).toBeDefined();
  });

  test("shows an equal failure again after the read recovered while its notice was hidden", () => {
    const { show } = renderDismissed("hidden-recovery");
    show({ text: failure, isShown: false });
    show({ text: null, isShown: false });
    show({ text: failure, isShown: false });
    show({ text: failure });
    expect(screen.getByText(failure)).toBeDefined();
  });

  test("shows a failure with another text", () => {
    const { show } = renderDismissed("other-text");
    show({ text: "fatal: bad object" });
    expect(screen.getByText("fatal: bad object")).toBeDefined();
  });

  test("stays dismissed while the same read runs again and fails in the same way", () => {
    const { show } = renderDismissed("reads-again");
    show({ text: null, isReading: true });
    show({ text: failure });
    expect(screen.queryByText(failure)).toBeNull();
  });

  test("stays dismissed after its view closes and opens, and only for its own scope", () => {
    const { unmount } = renderDismissed("reopened");
    unmount();
    const reopened = render(<ReadOwner scope="reopened" text={failure} />);
    expect(screen.queryByText(failure)).toBeNull();
    reopened.unmount();
    render(<ReadOwner scope="another" text={failure} />);
    expect(screen.getByText(failure)).toBeDefined();
  });
});
