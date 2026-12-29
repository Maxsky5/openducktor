import { describe, expect, mock, test } from "bun:test";
import type {
  NotificationClickEvent,
  NotificationOccurrence,
  NotificationSettings,
} from "@openducktor/contracts";
import {
  type BrowserNotificationInstance,
  createBrowserNotificationBridge,
} from "./browser-notification-bridge";

const occurrence: NotificationOccurrence = {
  occurrenceId: "workflow.closed:workspace-1:task-1:event-1",
  kind: "workflow.closed",
  workspaceId: "workspace-1",
  repositoryLabel: "Repo",
  task: { id: "task-1", title: "Build notifications" },
  status: "Task moved to Closed.",
  navigationTarget: { type: "kanban_task", workspaceId: "workspace-1", taskId: "task-1" },
};

const createCoordinator = () => ({
  supported: true,
  getFailureMessage: mock((): string | null => null),
  publishOccurrence: mock(
    async (occurrence: NotificationOccurrence, settings: NotificationSettings) => ({
      occurrence,
      settings,
    }),
  ),
  subscribeOccurrences: mock(
    (_listener: (value: NotificationOccurrence, settings: NotificationSettings) => void) =>
      () => {},
  ),
  isExternalDeliveryOwner: mock(() => true),
  claimExternalDelivery: mock(async (_occurrenceId: string) => true),
  isAnyTabFocused: mock(async () => false),
  dispose: mock(() => {}),
});

/** A fake Notification class that keeps its instances and the arguments that made them. */
const createTestNotification = (
  readPermission: () => NotificationPermission = () => "granted",
  requestPermission = async (): Promise<NotificationPermission> => readPermission(),
) =>
  class TestNotification implements BrowserNotificationInstance {
    static readonly instances: TestNotification[] = [];
    static get permission(): NotificationPermission {
      return readPermission();
    }
    static readonly requestPermission = requestPermission;
    onclick: ((event: Event) => void) | null = null;
    onclose: ((event: Event) => void) | null = null;
    onerror: ((event: Event) => void) | null = null;
    onshow: ((event: Event) => void) | null = null;
    silent: boolean | null = null;
    constructor(
      readonly title: string,
      readonly options?: NotificationOptions,
    ) {
      TestNotification.instances.push(this);
    }
    close(): void {}
  };

describe("browser notification bridge", () => {
  test("does not claim that it can open browser notification settings", async () => {
    const bridge = createBrowserNotificationBridge({
      NativeNotification: null,
      coordinator: createCoordinator(),
      focusWindow: () => {},
    });

    await expect(bridge.openSystemSettings()).rejects.toThrow(
      "System notification settings cannot be opened from browser mode.",
    );
  });

  test("claims external delivery before dispatch starts", async () => {
    const coordinator = createCoordinator();
    const bridge = createBrowserNotificationBridge({
      NativeNotification: null,
      coordinator,
      focusWindow: () => {},
    });
    const expected = new Error("delivery failed");

    await expect(
      bridge.withExternalDeliveryOwnership(occurrence.occurrenceId, async (owner) => {
        expect(coordinator.claimExternalDelivery).toHaveBeenCalledWith(occurrence.occurrenceId);
        expect(owner).toBe(true);
        throw expected;
      }),
    ).rejects.toBe(expected);
  });

  test("does not request permission until the explicit action", async () => {
    let permission: NotificationPermission = "default";
    const requestPermission = mock(async () => {
      permission = "granted";
      return permission;
    });
    const NativeNotification = createTestNotification(() => permission, requestPermission);
    const bridge = createBrowserNotificationBridge({
      NativeNotification,
      coordinator: createCoordinator(),
      canGuaranteeSilent: true,
      focusWindow: () => {},
    });

    expect(await bridge.getCapability()).toMatchObject({
      platform: "browser",
      supported: true,
      permission: "prompt",
    });
    expect(requestPermission).not.toHaveBeenCalled();

    expect(await bridge.requestPermission()).toMatchObject({ permission: "granted" });
    expect(requestPermission).toHaveBeenCalledTimes(1);
  });

  test.each([
    [
      "denied",
      "denied",
      "Browser notification permission is denied. Enable it in browser settings.",
    ],
    ["default", "prompt", "Browser notification permission is needed."],
  ] as const)(
    "blocks delivery with %s browser permission as %s permission",
    async (browserPermission, permission, message) => {
      const bridge = createBrowserNotificationBridge({
        NativeNotification: createTestNotification(() => browserPermission),
        coordinator: createCoordinator(),
        canGuaranteeSilent: true,
        focusWindow: () => {},
      });

      await expect(
        bridge.showOsNotification({
          occurrenceId: occurrence.occurrenceId,
          title: "Task closed",
          body: "Task moved to Closed.",
          silent: true,
          navigationTarget: occurrence.navigationTarget,
        }),
      ).resolves.toEqual({ status: "denied", permission, message });
    },
  );

  test("keeps a coordination failure after unrelated OS delivery succeeds", async () => {
    const failureMessage: string | null = "Lock snapshot failed.";
    const coordinator = createCoordinator();
    coordinator.getFailureMessage.mockImplementation(() => failureMessage);
    const NativeNotification = createTestNotification();
    const bridge = createBrowserNotificationBridge({
      NativeNotification,
      coordinator,
      canGuaranteeSilent: true,
      focusWindow: () => {},
    });

    expect(await bridge.getCapability()).toEqual({
      platform: "browser",
      supported: true,
      permission: "granted",
      canGuaranteeSilent: true,
      canOpenSystemSettings: false,
      failureMessage: "Browser notification coordination failed: Lock snapshot failed.",
    });

    const delivery = bridge.showOsNotification({
      occurrenceId: occurrence.occurrenceId,
      title: "Notifications are working",
      body: "This is an OS notification test.",
      silent: true,
      navigationTarget: occurrence.navigationTarget,
    });
    await Promise.resolve();
    NativeNotification.instances[0]?.onshow?.(new Event("show"));

    await expect(delivery).resolves.toEqual({ status: "shown" });
    expect(await bridge.getCapability()).toEqual({
      platform: "browser",
      supported: true,
      permission: "granted",
      canGuaranteeSilent: true,
      canOpenSystemSettings: false,
      failureMessage: "Browser notification coordination failed: Lock snapshot failed.",
    });
  });

  test("sends one silent notification and publishes its exact click target", async () => {
    const NativeNotification = createTestNotification();
    const focusWindow = mock(() => {});
    const bridge = createBrowserNotificationBridge({
      NativeNotification,
      coordinator: createCoordinator(),
      canGuaranteeSilent: true,
      focusWindow,
    });
    const clicks: NotificationClickEvent[] = [];
    bridge.subscribeClicks((event: NotificationClickEvent) => clicks.push(event));
    const request = {
      occurrenceId: occurrence.occurrenceId,
      title: "Task Closed - task-1",
      body: "Repo - Build notifications",
      silent: true as const,
      navigationTarget: occurrence.navigationTarget,
    };

    const delivery = bridge.showOsNotification(request);
    await Promise.resolve();
    const shownNotification = NativeNotification.instances[0];
    if (!shownNotification) throw new Error("The browser notification was not constructed.");
    shownNotification.onshow?.(new Event("show"));

    await expect(delivery).resolves.toEqual({ status: "shown" });
    expect(NativeNotification.instances).toHaveLength(1);
    expect(shownNotification.title).toBe(request.title);
    expect(shownNotification.options).toEqual({
      body: request.body,
      data: request.navigationTarget,
      silent: true,
    });
    shownNotification.onclick?.(new Event("click"));
    expect(focusWindow).toHaveBeenCalledTimes(1);
    expect(clicks).toEqual([{ navigationTarget: request.navigationTarget }]);
  });

  test("reports cross-tab coordination as unsupported without weaker delivery", async () => {
    const coordinator = createCoordinator();
    coordinator.supported = false;
    const bridge = createBrowserNotificationBridge({
      NativeNotification: createTestNotification(),
      coordinator,
      canGuaranteeSilent: false,
      focusWindow: () => {},
    });

    expect(await bridge.getCapability()).toEqual({
      platform: "browser",
      supported: false,
      permission: "granted",
      canGuaranteeSilent: false,
      canOpenSystemSettings: false,
      failureMessage: "This browser cannot coordinate notifications and sound across tabs.",
    });
  });
});
