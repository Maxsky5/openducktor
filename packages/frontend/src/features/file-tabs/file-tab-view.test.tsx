import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { afterEach, beforeEach, expect, mock, spyOn, test } from "bun:test";
import { act, render } from "@testing-library/react";
import { memo, type ReactElement } from "react";
import * as filePreview from "@/components/features/agents/task-execution-file-preview";
import { fileTabEntry } from "@/features/session-panels/session-panel-layout";
import { QueryProvider } from "@/test-utils/query-provider";
import { cleanFileTab, editFileTab } from "@/test-utils/file-tab-edits";
import { type FileTabRegistry, useFileTabRegistry } from "./file-tab-registry";
import { FileTabView } from "./file-tab-view";

const OWNER = "owner";
const file = { rootPath: "/repo", relativePath: "a.ts" };

type PreviewProps = Parameters<typeof filePreview.TaskExecutionSelectedFilePreview>[0];
let previews: PreviewProps[] = [];
let preview: { mockRestore: () => void };

function Preview(props: PreviewProps) {
  previews.push(props);
  return <div />;
}

beforeEach(() => {
  previews = [];
  // Bun calls the mock as a function, but the exported component has React's memo shape.
  preview = spyOn(filePreview, "TaskExecutionSelectedFilePreview").mockImplementation(
    Object.assign(Preview, memo(Preview)),
  );
});

afterEach(() => preview.mockRestore());

const renderView = (isPreview: boolean, onKeep: () => void = () => {}) => {
  let registry!: FileTabRegistry;
  function Probe(): null {
    registry = useFileTabRegistry();
    return null;
  }
  const ui = (key: string): ReactElement => (
    <QueryProvider>
      <Probe />
      <FileTabView
        runnerId={TEST_RUNNER_ID}
        key={key}
        tab={fileTabEntry(file, isPreview)}
        ownerKey={OWNER}
        isShown
        focusRequest={0}
        onFocusDone={() => {}}
        onKeep={onKeep}
        onFileSaved={() => {}}
      />
    </QueryProvider>
  );
  const rendered = render(ui("right"));
  return {
    rendered,
    remount: (key: string) => rendered.rerender(ui(key)),
    registry: () => registry,
  };
};

test("every view of a tab edits the one editor state of the tab", () => {
  const { rendered, remount, registry } = renderView(false);
  try {
    const firstStore = previews.at(-1)?.store;
    expect(firstStore).toBe(registry().editor(OWNER, file).store);

    remount("bottom");

    expect(previews.at(-1)?.store).toBe(firstStore);
  } finally {
    rendered.unmount();
  }
});

test("the first edit keeps a preview tab", () => {
  const onKeep = mock(() => {});
  const { rendered, registry } = renderView(true, onKeep);
  try {
    act(() => cleanFileTab(registry(), OWNER, file));
    expect(onKeep).not.toHaveBeenCalled();

    act(() => editFileTab(registry(), OWNER, file));

    expect(onKeep).toHaveBeenCalledTimes(1);
  } finally {
    rendered.unmount();
  }
});

test("a preview tab that shows another file edits the state of that file", () => {
  let registry!: FileTabRegistry;
  function Probe(): null {
    registry = useFileTabRegistry();
    return null;
  }
  const other = { rootPath: "/repo", relativePath: "b.ts" };
  const ui = (shown: typeof file): ReactElement => (
    <QueryProvider>
      <Probe />
      <FileTabView
        runnerId={TEST_RUNNER_ID}
        tab={fileTabEntry(shown, true)}
        ownerKey={OWNER}
        isShown
        focusRequest={0}
        onFocusDone={() => {}}
        onKeep={() => {}}
        onFileSaved={() => {}}
      />
    </QueryProvider>
  );
  const rendered = render(ui(file));
  try {
    rendered.rerender(ui(other));

    expect(previews.at(-1)?.store).toBe(registry.editor(OWNER, other).store);
    expect(previews.at(-1)?.preservePreviousSnapshot).toBe(true);
  } finally {
    rendered.unmount();
  }
});
