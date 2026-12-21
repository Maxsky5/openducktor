import { afterEach, beforeEach, expect, jest, mock, spyOn, test } from "bun:test";
import { TEST_RUNNER_ID } from "@openducktor/frontend-core/test-support/runner-fixture";
import { EventEmitter, once } from "node:events";
import {
  CODEX_RUNTIME_DESCRIPTOR,
  DEFAULT_AGENT_RUNTIMES,
  OPENCODE_RUNTIME_DESCRIPTOR,
  type AgentGeneratedImageReadInput,
  type AgentGeneratedImageReadResult,
  type AgentImageGenerationPart,
  type AgentSessionLiveRef,
} from "@openducktor/contracts";
import type { AgentImageGenerationMessageMeta } from "@openducktor/frontend-core/types/agent-orchestrator";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { mergeAgentImageGeneration } from "@openducktor/core";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { replaceNavigatorClipboard } from "@/test-utils/mock-clipboard";
import { withMockedToast } from "@/test-utils/mock-toast";
import {
  RuntimeDefinitionsContext,
  type RuntimeDefinitionsContextValue,
} from "@openducktor/frontend-core/app-state/app-state-contexts";
import { AgentOperationsContext } from "@openducktor/frontend-core/sessions/session-contexts";
import type { AgentOperationsContextValue } from "@/types/state-slices";
import * as imageWorkerClient from "@/lib/generated-images/image-worker-client";
import { agentGeneratedImageQueryKeys } from "@/state/queries/agent-generated-images";
import { AgentChatImageGeneration } from "./agent-chat-image-generation";
import { AgentChatImageSessionContext } from "./agent-chat-image-session-context";

const ref = {
  runnerId: TEST_RUNNER_ID,
  workspaceId: "workspace-1",
  runtimeKind: "codex" as const,
  workingDirectory: "/repo/worktree",
  externalSessionId: "thread",
};
const part: AgentImageGenerationPart = {
  kind: "image_generation",
  itemId: "image",
  messageId: "image",
  partId: "image",
  turnId: "turn",
  status: "completed",
  revisedPrompt: "A yellow duck",
  savedPath: "/runtime/duck.png",
  output: { revision: "output-v2" },
};
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII=";
const payload = (input: AgentGeneratedImageReadInput): AgentGeneratedImageReadResult => ({
  ...input,
  mime: "image/png",
  base64: png,
  byteLength: atob(png).length,
});
const images: HTMLImageElement[] = [];
let imageStarts: EventEmitter;
const queryClients = new Set<QueryClient>();
let decodeImage: ReturnType<typeof spyOn<typeof imageWorkerClient, "decodeGeneratedImage">>;
const originalImage = globalThis.Image;
let createUrl: ReturnType<typeof spyOn<typeof URL, "createObjectURL">>;
let revokeUrl: ReturnType<typeof spyOn<typeof URL, "revokeObjectURL">>;
const originalObserver = globalThis.IntersectionObserver;
let initiallyVisible = true;
const observers: PreviewIntersectionObserver[] = [];
class PreviewIntersectionObserver implements IntersectionObserver {
  readonly root = null;
  readonly rootMargin = "200px";
  readonly scrollMargin = "0px";
  readonly thresholds = [0];
  private target: Element | undefined;
  constructor(private readonly callback: IntersectionObserverCallback) {
    observers.push(this);
  }
  observe(target: Element) {
    this.target = target;
    this.show(initiallyVisible);
  }
  show(isIntersecting: boolean) {
    const target = this.target;
    if (!target) return;
    const rect = target.getBoundingClientRect();
    this.callback(
      [
        {
          isIntersecting,
          target,
          time: 0,
          intersectionRatio: isIntersecting ? 1 : 0,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
        },
      ],
      this,
    );
  }
  disconnect() {
    this.target = undefined;
  }
  unobserve() {
    this.target = undefined;
  }
  takeRecords(): IntersectionObserverEntry[] {
    return [];
  }
}
beforeEach(() => {
  notifyManager.setNotifyFunction((notify) => {
    act(notify);
  });
  decodeImage = spyOn(imageWorkerClient, "decodeGeneratedImage").mockImplementation(
    async (_data, signal) => {
      signal.throwIfAborted();
      return Uint8Array.from(atob(png), (character) => character.charCodeAt(0)).buffer;
    },
  );
  images.length = 0;
  imageStarts = new EventEmitter();
  initiallyVisible = true;
  observers.length = 0;
  globalThis.IntersectionObserver = PreviewIntersectionObserver;
  globalThis.Image = class extends originalImage {
    constructor() {
      super();
      images.push(this);
      imageStarts.emit(String(images.length - 1));
    }
  };
  let next = 0;
  createUrl = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:image-${++next}`);
  revokeUrl = spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});
afterEach(async () => {
  await Promise.all([...queryClients].map((client) => client.cancelQueries()));
  for (const client of queryClients) client.clear();
  queryClients.clear();
  notifyManager.setNotifyFunction((notify) => notify());
  decodeImage.mockRestore();
  globalThis.Image = originalImage;
  globalThis.IntersectionObserver = originalObserver;
  createUrl.mockRestore();
  revokeUrl.mockRestore();
});

const definitions = (supported: boolean): RuntimeDefinitionsContextValue => {
  const descriptor = {
    ...CODEX_RUNTIME_DESCRIPTOR,
    capabilities: {
      ...CODEX_RUNTIME_DESCRIPTOR.capabilities,
      optionalSurfaces: {
        ...CODEX_RUNTIME_DESCRIPTOR.capabilities.optionalSurfaces,
        supportsImageGeneration: supported,
      },
    },
  };
  return {
    runtimeDefinitions: [descriptor, OPENCODE_RUNTIME_DESCRIPTOR],
    availableRuntimeDefinitions: [descriptor],
    agentRuntimes: DEFAULT_AGENT_RUNTIMES,
    isLoadingRuntimeDefinitions: false,
    runtimeDefinitionsError: null,
    refreshRuntimeDefinitions: async () => [descriptor],
    isLoadingRuntimeSettings: false,
    runtimeSettingsError: null,
    hasRuntimeSettingsSnapshot: true,
    refreshRuntimeSettings: async () => {},
    loadRepoRuntimeCatalog: async () => {
      throw new Error("unexpected catalog read");
    },
    loadRepoRuntimeFileSearch: async () => [],
  };
};
const operations = (
  readGeneratedImage: AgentOperationsContextValue["readGeneratedImage"],
): AgentOperationsContextValue => ({
  readGeneratedImage,
  describeGeneratedImages: async () => {
    throw new Error("Unexpected image metadata read");
  },
  beginGeneratedImageBatch: async ({ ref, images }) => ({
    ref,
    admittedImages: images,
    batchId: "00000000-0000-4000-8000-000000000000",
  }),
  releaseGeneratedImageBatch: async () => {},
  readSessionTodos: async () => [],
  readSessionHistory: async () => [],
  readSessionSubagentHistory: async () => [],
  readSessionHistoryPage: async () => {
    throw new Error("Unexpected history page read");
  },
  readSessionToolPart: async () => {
    throw new Error("Unexpected tool part read");
  },
  loadAgentSessionHistory: async () => null,
  loadEarlierAgentSessionHistory: async () => null,
  loadAgentSessionContext: async () => {},
  sendAgentMessage: async () => null,
  manageAgentMessageQueue: async () => {},
  stopAgentSession: async () => {},
  continueInterruptedTurn: async () => undefined,
  cancelUsageLimitAutoResume: async () => {},
  updateAgentSessionModel: async () => {},
  replyAgentApproval: async () => {},
  answerAgentQuestion: async () => {},
  allowDeniedAction: async () => {},
});
const harness = (
  read = mock(async (input: AgentGeneratedImageReadInput) => payload(input)),
  supported = true,
  initialPart: AgentImageGenerationMessageMeta = part,
  describe?: AgentOperationsContextValue["describeGeneratedImages"],
  initialRef: AgentSessionLiveRef = ref,
) => {
  const client = new QueryClient();
  queryClients.add(client);
  const runtimeDefinitions = definitions(supported);
  const actions = operations(read);
  if (describe) actions.describeGeneratedImages = describe;
  const Wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={client}>
      <RuntimeDefinitionsContext.Provider value={runtimeDefinitions}>
        <AgentOperationsContext.Provider value={actions}>
          {children}
        </AgentOperationsContext.Provider>
      </RuntimeDefinitionsContext.Provider>
    </QueryClientProvider>
  );
  const content = (
    sessionRef: AgentSessionLiveRef = ref,
    imagePart: AgentImageGenerationMessageMeta = part,
  ) => (
    <AgentChatImageSessionContext.Provider value={sessionRef}>
      <AgentChatImageGeneration part={imagePart} />
    </AgentChatImageSessionContext.Provider>
  );
  const view = render(content(initialRef, initialPart), { wrapper: Wrapper });
  return { client, read, view, content };
};
const waitForImage = async (index = 0): Promise<HTMLImageElement> => {
  if (!images[index]) {
    await once(imageStarts, String(index), { signal: AbortSignal.timeout(500) }).catch((cause) => {
      throw new Error(`Preview ${index} has not started.`, { cause });
    });
  }
  return images[index]!;
};

const waitForImageCacheRelease = async (client: QueryClient): Promise<void> => {
  const cache = client.getQueryCache();
  const isEmpty = () => cache.findAll({ queryKey: agentGeneratedImageQueryKeys.all }).length === 0;
  if (isEmpty()) return;

  const released = Promise.withResolvers<void>();
  const unsubscribe = cache.subscribe((event) => {
    if (event.type === "removed" && isEmpty()) released.resolve();
  });
  const timeout = setTimeout(
    () => released.reject(new Error("Generated image bytes stayed in the query cache.")),
    500,
  );
  try {
    await released.promise;
  } finally {
    clearTimeout(timeout);
    unsubscribe();
  }
};

const loadImage = async (index = 0) => {
  const image = await waitForImage(index);
  Object.defineProperties(image, { naturalWidth: { value: 200 }, naturalHeight: { value: 100 } });
  await act(async () => {
    image.onload?.(new Event("load"));
  });
};

test("downloads and copies the PNG from the card and preview without another read", async () => {
  const clipboard = navigator.clipboard;
  const previousItems = await clipboard.read();
  try {
    await withMockedToast(async ({ toastSuccessMock }) => {
      const { read } = harness();
      expect(screen.queryByRole("link", { name: "Download generated image" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Copy generated image" })).toBeNull();
      await loadImage();
      const download = screen.getByRole("link", { name: "Download generated image" });
      expect(download.getAttribute("href")).toBe(screen.getByRole("img").getAttribute("src"));
      expect(download.getAttribute("download")).toBe("generated-image.png");
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy generated image" }));
      });
      const items = await clipboard.read();
      expect(items).toHaveLength(1);
      expect(items[0]!.types).toEqual(["image/png"]);
      const copiedImage = await items[0]!.getType("image/png");
      const expectedBytes = Uint8Array.from(atob(png), (character) => character.charCodeAt(0));
      expect(new Uint8Array(await copiedImage.arrayBuffer())).toEqual(expectedBytes);
      expect(toastSuccessMock).toHaveBeenCalledWith("Image copied");
      expect(
        screen.getByRole("button", { name: "Image details" }).getAttribute("aria-expanded"),
      ).toBe("false");
      expect(screen.queryByRole("dialog")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Open generated image preview" }));
      const dialog = await screen.findByRole("dialog", { name: "Generated image" });
      fireEvent.load(within(dialog).getByRole("img", { hidden: true }));
      await within(dialog).findByRole("button", { name: "Copy generated image" });
      expect(
        within(dialog).getByRole("link", { name: "Download generated image" }).getAttribute("href"),
      ).toBe(download.getAttribute("href"));
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Copy generated image" }));
      });
      const previewItems = await clipboard.read();
      const previewCopy = await previewItems[0]!.getType("image/png");
      expect(new Uint8Array(await previewCopy.arrayBuffer())).toEqual(expectedBytes);
      expect(toastSuccessMock).toHaveBeenCalledTimes(2);
      expect(read).toHaveBeenCalledTimes(1);
    });
  } finally {
    await clipboard.write(previousItems);
  }
});

test("keeps copy controls stable and prevents repeat writes while copying", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const write = spyOn(navigator.clipboard, "write").mockImplementation(() => pending);
  try {
    await withMockedToast(async ({ toastSuccessMock }) => {
      harness();
      await loadImage();
      jest.useFakeTimers();
      const copyButton = screen.getByRole("button", { name: "Copy generated image" });
      act(() => copyButton.focus());
      const label = copyButton.textContent;
      fireEvent.click(copyButton);
      expect(copyButton.hasAttribute("disabled")).toBe(false);
      expect(copyButton.getAttribute("aria-disabled")).toBe("true");
      expect(copyButton.textContent).toBe(label);
      expect(document.activeElement).toBe(copyButton);
      fireEvent.click(copyButton);
      expect(write).toHaveBeenCalledTimes(1);
      expect(toastSuccessMock).not.toHaveBeenCalled();
      await act(async () => finish());
      expect(copyButton.getAttribute("aria-disabled")).toBe("false");
      expect(toastSuccessMock).toHaveBeenCalledWith("Image copied");
      expect(copyButton.querySelector(".lucide-check")).toBeTruthy();
      expect(copyButton.querySelector(".lucide-copy")).toBeNull();
      act(() => jest.advanceTimersByTime(1999));
      expect(copyButton.querySelector(".lucide-check")).toBeTruthy();
      act(() => jest.advanceTimersByTime(1));
      expect(copyButton.querySelector(".lucide-copy")).toBeTruthy();
      expect(document.activeElement).toBe(copyButton);
    });
  } finally {
    finish();
    jest.useRealTimers();
    write.mockRestore();
  }
});

test("reports denied clipboard access and lets the user retry or download", async () => {
  const write = spyOn(navigator.clipboard, "write").mockRejectedValue(
    new DOMException("Clipboard denied", "NotAllowedError"),
  );
  try {
    await withMockedToast(async ({ toastSuccessMock, toastErrorMock }) => {
      harness();
      await loadImage();
      const copyButton = screen.getByRole("button", { name: "Copy generated image" });
      await act(async () => fireEvent.click(copyButton));
      expect(toastSuccessMock).not.toHaveBeenCalled();
      expect(toastErrorMock).toHaveBeenCalledWith(
        "Permission denied: clipboard access not allowed",
        {
          description: "Try again or use Download to save this image.",
        },
      );
      expect(copyButton.hasAttribute("disabled")).toBe(false);
      expect(screen.getByRole("link", { name: "Download generated image" })).toBeTruthy();
      expect(screen.getByRole("img")).toBeTruthy();
      write.mockResolvedValue();
      await act(async () => fireEvent.click(copyButton));
      expect(toastSuccessMock).toHaveBeenCalledWith("Image copied");
    });
  } finally {
    write.mockRestore();
  }
});

test("explains unavailable image copying while keeping download available", async () => {
  const restoreClipboard = replaceNavigatorClipboard(mock(async () => {}));
  try {
    await withMockedToast(async ({ toastSuccessMock, toastErrorMock }) => {
      harness();
      await loadImage();
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Copy generated image" })),
      );
      expect(toastSuccessMock).not.toHaveBeenCalled();
      expect(toastErrorMock).toHaveBeenCalledWith("Image copying is unavailable", {
        description: "Use Download to save this image.",
      });
      expect(screen.getByRole("link", { name: "Download generated image" })).toBeTruthy();
    });
  } finally {
    restoreClipboard();
  }
});

test("waits for PNG decode then shares one URL between thumbnail and accessible dialog", async () => {
  const { view, client } = harness();
  await waitForImage();
  expect(images).toHaveLength(1);
  expect(view.container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  expect(screen.queryByText("Loading image preview…")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open generated image preview" })).toBeNull();
  await loadImage();
  expect(view.container.querySelector('[data-slot="skeleton"]')).toBeNull();
  expect(screen.queryByText("View image")).toBeNull();
  const trigger = screen.getByRole("button", { name: "Open generated image preview" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Generated image" });
  expect(document.activeElement).toBe(dialog);
  expect(
    screen.getAllByRole("img", { hidden: true }).map((image) => image.getAttribute("src")),
  ).toEqual(["blob:image-1", "blob:image-1"]);
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(trigger);
  view.unmount();
  expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
  await waitForImageCacheRelease(client);
});

test("reveals the full prompt on request and keeps the preview header short", async () => {
  const revisedPrompt =
    "A detailed yellow duck beside a quiet lake with reeds and reflected morning light. ".repeat(
      60,
    );
  const { view } = harness(undefined, true, { ...part, revisedPrompt });
  expect(view.container.textContent).not.toContain(revisedPrompt);
  fireEvent.click(screen.getByRole("button", { name: "Image details" }));
  const promptButton = screen.getByRole("button", { name: "View prompt" });
  expect(promptButton.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(promptButton);
  expect(promptButton.getAttribute("aria-expanded")).toBe("true");
  expect(view.container.textContent).toContain(revisedPrompt);
  expect(screen.getByText(part.savedPath!)).toBeTruthy();
  fireEvent.click(promptButton);
  expect(view.container.textContent).not.toContain(revisedPrompt);
  await loadImage();
  const trigger = screen.getByRole("button", { name: "Open generated image preview" });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole("dialog", { name: "Generated image" });
  expect(dialog.textContent).not.toContain(revisedPrompt);
  expect(document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent).toBe(
    "Preview of the generated image.",
  );
  expect(view.container.textContent).not.toContain(revisedPrompt);
  expect(dialog.querySelector("img")?.alt).toBe(revisedPrompt);
  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(document.activeElement).toBe(trigger);
});

test("truncated PNGs stay completed with a visible preview error", async () => {
  harness();
  await waitForImage();
  expect(images).toHaveLength(1);
  await act(async () => {
    images[0]!.onerror?.(new Event("error"));
  });
  expect(screen.getByText("Image generated")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toContain("PNG could not be displayed");
  expect(screen.queryByRole("button", { name: "Open generated image preview" })).toBeNull();
});

for (const field of ["externalSessionId", "workspaceId"] as const) {
  test(`switching ${field} during a host read cannot show the old image`, async () => {
    let resolve!: (value: AgentGeneratedImageReadResult) => void;
    const pending = new Promise<AgentGeneratedImageReadResult>((done) => {
      resolve = done;
    });
    const read = mock((input: AgentGeneratedImageReadInput) =>
      input.ref[field] === ref[field] ? pending : Promise.resolve(payload(input)),
    );
    const { view, content } = harness(read);
    view.rerender(content({ ...ref, [field]: "other" }));
    await loadImage();
    const currentSrc = screen.getByRole("img").getAttribute("src");
    await act(async () => {
      resolve(
        payload({
          runnerId: TEST_RUNNER_ID,
          ref,
          itemId: part.itemId,
          turnId: part.turnId,
          revision: part.output!.revision,
        }),
      );
    });
    expect(images).toHaveLength(1);
    expect(screen.getByRole("img").getAttribute("src")).toBe(currentSrc);
  });
}

test("switching during decode revokes the old URL and ignores a captured stale callback", async () => {
  const { view, content } = harness();
  await waitForImage();
  expect(images).toHaveLength(1);
  const staleLoad = images[0]!.onload!;
  view.rerender(content({ ...ref, externalSessionId: "other" }));
  expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
  await act(async () => {
    staleLoad.call(images[0]!, new Event("load"));
  });
  expect(screen.queryByRole("img")).toBeNull();
  await loadImage(1);
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:image-2");
});

test("a changed output revision replaces the preview and ignores the previous decode", async () => {
  const { view, content, read } = harness();
  await waitForImage();
  expect(images).toHaveLength(1);
  const staleLoad = images[0]!.onload!;
  view.rerender(content(ref, { ...part, output: { revision: "new-output" } }));
  expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
  await act(async () => {
    staleLoad.call(images[0]!, new Event("load"));
  });
  expect(screen.queryByRole("img")).toBeNull();
  await loadImage(1);
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:image-2");
  expect(read).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("button", { name: "Image details" }));
  view.rerender(
    content(ref, { ...part, savedPath: "/display-only.png", output: { revision: "new-output" } }),
  );
  expect(screen.getByText("/display-only.png")).toBeTruthy();
  expect(screen.getByRole("img").getAttribute("src")).toBe("blob:image-2");
  expect(read).toHaveBeenCalledTimes(2);
});

test("unsupported runtime and completed output without a source never read bytes", () => {
  const first = harness(undefined, false);
  expect(first.read).not.toHaveBeenCalled();
  expect(screen.getByText("This runtime does not support image previews.")).toBeTruthy();
  first.view.unmount();
  const { output: _output, savedPath: _savedPath, ...withoutOutput } = part;
  const second = harness(undefined, true, withoutOutput);
  expect(second.read).not.toHaveBeenCalled();
  expect(screen.getByText(/runtime did not report image output/)).toBeTruthy();
});

test("loads a completed earlier image from Codex after a handoff to OpenCode", async () => {
  const { read } = harness(undefined, true, { ...part, sourceSession: ref }, undefined, {
    ...ref,
    externalSessionId: "active-opencode",
    runtimeKind: "opencode",
  });
  await loadImage();
  expect(screen.getByRole("img", { name: "A yellow duck" })).toBeTruthy();
  expect(read).toHaveBeenCalledWith(
    expect.objectContaining({
      ref,
      itemId: part.itemId,
      turnId: "turn",
      revision: "output-v2",
    }),
  );
});

test("history without media removes the preview, releases its URL, and stops obsolete reads", async () => {
  const { view, content, client, read } = harness();
  try {
    await loadImage();
    expect(read).toHaveBeenCalledTimes(1);
    const { output: _output, savedPath: _savedPath, ...empty } = part;
    const cleared = mergeAgentImageGeneration(part, empty, "history", part);
    view.rerender(content(ref, cleared));
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByText(part.savedPath!)).toBeNull();
    expect(screen.getByText("Image generated")).toBeTruthy();
    expect(screen.getByText(/runtime did not report image output/)).toBeTruthy();
    expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
    await waitForImageCacheRelease(client);
    view.rerender(content(ref, mergeAgentImageGeneration(cleared, empty, "history", cleared)));
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    client.clear();
  }
});

for (const status of ["running", "failed", "interrupted", "incomplete"] as const) {
  test(`renders ${status} separately from preview availability`, () => {
    const { output: _output, ...metadata } = part;
    render(<AgentChatImageGeneration part={{ ...metadata, status }} />);
    expect(screen.queryByText("Loading image preview…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Open generated image preview" })).toBeNull();
  });
}

for (const resetsAtEpochSeconds of [undefined, 2000000000]) {
  test(`usage limits preserve the failure and supplied reset time ${resetsAtEpochSeconds}`, () => {
    const failure: NonNullable<AgentImageGenerationPart["failure"]> = {
      kind: "usage_limit",
      message: "Image generation quota reached.",
    };
    if (resetsAtEpochSeconds !== undefined) failure.resetsAtEpochSeconds = resetsAtEpochSeconds;
    const { output: _output, ...metadata } = part;
    const { read } = harness(undefined, true, { ...metadata, status: "failed", failure });
    expect(screen.getByText("Image generation limit reached")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(failure.message);
    expect(Boolean(screen.queryByText(/Wait until/))).toBe(resetsAtEpochSeconds !== undefined);
    expect(
      Boolean(
        screen.queryByText(
          "Check image-generation usage limits in the runtime before requesting another image.",
        ),
      ),
    ).toBe(resetsAtEpochSeconds === undefined);
    expect(read).not.toHaveBeenCalled();
  });
}

test("shows a generating placeholder without reading image bytes", () => {
  const { read, view } = harness(undefined, true, { ...part, status: "running" });
  expect(screen.getByRole("status").textContent).toBe("Generating image…");
  expect(view.container.querySelector('[data-slot="skeleton"]')).toBeTruthy();
  expect(screen.queryByText(part.revisedPrompt!)).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

for (const identity of ["session", "image", "turn"] as const) {
  test(`closes image and prompt details when the ${identity} changes`, () => {
    const runningPart = { ...part, status: "running" as const };
    const { view, content } = harness(undefined, true, runningPart);
    fireEvent.click(screen.getByRole("button", { name: "Image details" }));
    fireEvent.click(screen.getByRole("button", { name: "View prompt" }));
    expect(screen.getByText(part.revisedPrompt!)).toBeTruthy();
    const nextRef = identity === "session" ? { ...ref, externalSessionId: "another-session" } : ref;
    const nextPart = { ...runningPart };
    if (identity === "image") nextPart.itemId = "another-image";
    if (identity === "turn") nextPart.turnId = "another-turn";
    view.rerender(content(nextRef, nextPart));
    const detailsButton = screen.getByRole("button", { name: "Image details" });
    expect(detailsButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(part.revisedPrompt!)).toBeNull();
    fireEvent.click(detailsButton);
    expect(screen.getByRole("button", { name: "View prompt" }).getAttribute("aria-expanded")).toBe(
      "false",
    );
  });
}

for (const transparentBackground of [true, false]) {
  test(`hides saved file, background ${transparentBackground}, and prompt controls until requested`, async () => {
    const { read } = harness(undefined, true, {
      ...part,
      transparentBackground,
    });
    await loadImage();
    const background = transparentBackground ? "Transparent" : "Opaque";
    expect(screen.queryByText(part.savedPath!)).toBeNull();
    expect(screen.queryByText("Background")).toBeNull();
    expect(screen.queryByRole("button", { name: "Copy generated image path" })).toBeNull();
    expect(screen.queryByRole("button", { name: "View prompt" })).toBeNull();
    const detailsButton = screen.getByRole("button", { name: "Image details" });
    expect(detailsButton.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(detailsButton);
    expect(detailsButton.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(part.savedPath!)).toBeTruthy();
    expect(screen.getByText(background)).toBeTruthy();
    expect(screen.queryByText(part.revisedPrompt!)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View prompt" }));
    expect(screen.getByText(part.revisedPrompt!)).toBeTruthy();
    fireEvent.click(detailsButton);
    expect(detailsButton.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(part.savedPath!)).toBeNull();
    expect(screen.queryByText(background)).toBeNull();
    expect(screen.queryByText(part.revisedPrompt!)).toBeNull();
    expect(screen.queryByRole("button", { name: "View prompt" })).toBeNull();
    expect(screen.getByRole("img", { name: part.revisedPrompt! })).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });
}

test("omits image details when the runtime supplies no metadata", () => {
  render(
    <AgentChatImageGeneration
      part={{
        kind: "image_generation",
        itemId: "image",
        messageId: "image",
        partId: "image",
        status: "running",
      }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Image details" })).toBeNull();
});

test("general failures preserve the reason and offer an action in the chat", () => {
  const failure = {
    kind: "generation_failed" as const,
    message: "The image service rejected the request.",
  };
  const { read } = harness(undefined, true, { ...part, status: "failed", failure });
  expect(screen.getByRole("alert").textContent).toContain(failure.message);
  expect(screen.getByRole("alert").textContent).toContain(
    "Ask the agent to explain this failure before trying again.",
  );
  expect(read).not.toHaveBeenCalled();
});

test("missing failure details state the limitation and an action", () => {
  harness(undefined, true, { ...part, status: "failed" });
  expect(screen.getByRole("alert").textContent).toContain("It did not provide a failure reason.");
  expect(screen.getByRole("alert").textContent).toContain(
    "Ask the agent to explain this failure before trying again.",
  );
});

test("copies the exact generated file path without opening the prompt", async () => {
  const writeText = mock(async (_value: string) => {});
  const restoreClipboard = replaceNavigatorClipboard(writeText);
  try {
    await withMockedToast(async ({ toastSuccessMock }) => {
      const savedPath = "/runtime/generated/my duck.png";
      harness(undefined, true, { ...part, savedPath, status: "running" });
      fireEvent.click(screen.getByRole("button", { name: "Image details" }));
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Copy generated image path" }));
      });
      expect(writeText).toHaveBeenCalledWith(savedPath);
      expect(toastSuccessMock).toHaveBeenCalledWith("Copied!", { description: savedPath });
      expect(
        screen.getByRole("button", { name: "View prompt" }).getAttribute("aria-expanded"),
      ).toBe("false");
    });
  } finally {
    restoreClipboard();
  }
});

test("offscreen previews do not read images and release bytes after leaving the viewport", async () => {
  initiallyVisible = false;
  const { view, client, read } = harness();
  try {
    expect(read).not.toHaveBeenCalled();
    await act(async () => observers[0]!.show(true));
    await loadImage();
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => observers[0]!.show(false));
    expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
    await waitForImageCacheRelease(client);
    await act(async () => observers[0]!.show(true));
    await loadImage(1);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    client.clear();
  }
});

test("an open dialog retains its preview until it closes outside the viewport", async () => {
  const { view, client } = harness();
  try {
    await loadImage();
    fireEvent.click(screen.getByRole("button", { name: "Open generated image preview" }));
    await screen.findByRole("dialog");
    await act(async () => observers[0]!.show(false));
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(revokeUrl).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
  } finally {
    view.unmount();
    client.clear();
  }
});

test("saved file metadata waits for visibility and refreshes its content revision", async () => {
  initiallyVisible = false;
  const { output: _output, ...saved } = part;
  let revision = "saved-first";
  const describe = mock(async () => ({ ref, images: [{ ...saved, output: { revision } }] }));
  const { view, client, read } = harness(undefined, true, saved, describe);
  try {
    expect(describe).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    await act(async () => observers[0]?.show(true));
    await loadImage();
    expect(describe).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.[0].revision).toBe("saved-first");
    const src = screen.getByRole("img").getAttribute("src");
    let finishRefresh!: () => void;
    describe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = () => resolve({ ref, images: [{ ...saved, output: { revision } }] });
        }),
    );
    let refresh!: Promise<void>;
    await act(async () => {
      refresh = client.invalidateQueries({ queryKey: ["agent-generated-image-metadata"] });
    });
    await waitFor(() => expect(describe).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("img").getAttribute("src")).toBe(src);
    expect(revokeUrl).not.toHaveBeenCalled();
    await act(async () => {
      finishRefresh();
      await refresh;
    });
    expect(images).toHaveLength(1);
    expect(read).toHaveBeenCalledTimes(1);
    revision = "saved-replaced";
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["agent-generated-image-metadata"] });
    });
    await loadImage(1);
    expect(read.mock.calls[1]?.[0].revision).toBe("saved-replaced");
  } finally {
    view.unmount();
    client.clear();
  }
});

test("an incomplete image explains a confirmed turn failure", () => {
  const { read } = harness(undefined, true, {
    ...part,
    status: "incomplete",
    incompleteReason: "runtime_failure",
  });
  expect(
    screen.getByText("The turn failed before the runtime confirmed an image result."),
  ).toBeTruthy();
  expect(screen.queryByText("Image generation failed")).toBeNull();
  expect(read).not.toHaveBeenCalled();
});

test("saved metadata survives scrolling and refreshes after offscreen invalidation", async () => {
  const { output: _output, ...saved } = part;
  let revision = "saved-first";
  const describe = mock(async () => ({ ref, images: [{ ...saved, output: { revision } }] }));
  const { view, client, read } = harness(undefined, true, saved, describe);
  try {
    await loadImage();
    await act(async () => observers[0]!.show(false));
    await waitForImageCacheRelease(client);
    expect(revokeUrl).toHaveBeenCalledWith("blob:image-1");
    await act(async () => observers[0]!.show(true));
    await loadImage(1);
    expect(describe).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[1]?.[0].revision).toBe("saved-first");
    await act(async () => observers[0]!.show(false));
    await waitForImageCacheRelease(client);
    revision = "saved-replaced";
    await act(async () => {
      await client.invalidateQueries({ queryKey: ["agent-generated-image-metadata"] });
    });
    expect(describe).toHaveBeenCalledTimes(1);
    let finishRefresh!: () => void;
    describe.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRefresh = () => resolve({ ref, images: [{ ...saved, output: { revision } }] });
        }),
    );
    await act(async () => observers[0]!.show(true));
    await waitFor(() => expect(describe).toHaveBeenCalledTimes(2));
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("status", { name: "Loading generated image preview" })).toBeTruthy();
    await act(async () => finishRefresh());
    await loadImage(2);
    expect(read).toHaveBeenCalledTimes(3);
    expect(read.mock.lastCall?.[0].revision).toBe("saved-replaced");
    expect(screen.getByRole("img").getAttribute("src")).toBe("blob:image-3");
  } finally {
    view.unmount();
    client.clear();
  }
});
