import { describe, expect, test } from "bun:test";
import {
  type BranchAutoUpdate,
  REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
} from "@openducktor/contracts";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "@openducktor/frontend-core/test-support/test-client-connection";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { QueryProvider } from "@/test-utils/query-provider";
import { BranchAutoUpdateSettings } from "./settings-branch-auto-update";

const OFF: BranchAutoUpdate = { enabled: false, intervalMinutes: 10 };

const renderSettings = ({ supported = true } = {}) => {
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      hasCapability: (capability) =>
        supported || capability !== REMOTE_BRANCH_AUTO_UPDATE_CAPABILITY,
    }),
  });
  const drafts: BranchAutoUpdate[] = [];
  function Harness() {
    const [value, setValue] = useState(OFF);
    return (
      <BranchAutoUpdateSettings
        value={value}
        disabled={false}
        onChange={(next) => {
          drafts.push(next);
          setValue(next);
        }}
      />
    );
  }
  render(<Harness />, {
    wrapper: ({ children }) => <QueryProvider connection={connection}>{children}</QueryProvider>,
  });
  return drafts;
};
const option = () =>
  screen.getByRole("switch", { name: "Update the default target branch automatically" });
/** The interval field opens and closes after the click. */
const toggleOption = () =>
  act(async () => {
    fireEvent.click(option());
  });
const interval = () =>
  screen.getByRole<HTMLInputElement>("spinbutton", { name: /Update interval/ });

describe("automatic branch update settings", () => {
  test("shows the interval with the option, and keeps it from 1 to 1440", async () => {
    const drafts = renderSettings();
    expect(screen.queryByRole("spinbutton")).toBeNull();

    await toggleOption();
    expect(interval().value).toBe("10");
    fireEvent.change(interval(), { target: { value: "5000" } });
    expect(drafts.at(-1)).toEqual({ enabled: true, intervalMinutes: 1440 });
    fireEvent.change(interval(), { target: { value: "" } });
    fireEvent.change(interval(), { target: { value: "0" } });
    expect(drafts.at(-1)).toEqual({ enabled: true, intervalMinutes: 1 });
    fireEvent.click(screen.getByRole("button", { name: /^Increase Update interval/ }));
    expect(drafts.at(-1)).toEqual({ enabled: true, intervalMinutes: 2 });

    await toggleOption();
    expect(drafts.at(-1)).toEqual({ enabled: false, intervalMinutes: 2 });
  });

  test("hides the option for a host that cannot update branches", () => {
    renderSettings({ supported: false });
    expect(screen.queryByRole("switch")).toBeNull();
  });
});
