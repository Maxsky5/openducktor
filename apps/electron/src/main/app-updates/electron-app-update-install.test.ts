import { describe, expect, mock, test } from "bun:test";
import {
  type AppUpdateState,
  canDownloadAppUpdate,
  canInstallAppUpdate,
} from "@openducktor/contracts";
import { ElectronLifecycleError } from "../../effect/electron-errors";
import {
  availableUpdate,
  createDownloadedService,
} from "./electron-app-update-service.test-support";

describe("electron app update install handoff", () => {
  test("install coordinates shutdown before invoking the updater install path", async () => {
    const order: string[] = [];
    const { adapter, service } = await createDownloadedService({
      installDownloadedUpdate: async (installHandoff) => {
        order.push("shutdown");
        await installHandoff();
        order.push("after-install-call");
      },
    });
    adapter.onPrepareInstall = () => {
      order.push("prepare");
    };

    const result = await service.install();

    expect(result.accepted).toBe(true);
    expect(order).toEqual(["prepare", "shutdown", "after-install-call"]);
    expect(adapter.prepareInstallCalls).toBe(1);
    expect(adapter.installCalls).toEqual([{ isSilent: false, isForceRunAfter: true }]);
  });

  test("does not shut down when the updater cannot prepare the install", async () => {
    const installDownloadedUpdate = mock(async () => {});
    const { adapter, service } = await createDownloadedService({ installDownloadedUpdate });
    adapter.onPrepareInstall = () => {
      throw new Error("updater preparation failed");
    };

    const result = await service.install();

    expect(installDownloadedUpdate).not.toHaveBeenCalled();
    expect(result.state).toMatchObject({
      status: "downloaded",
      error: {
        operation: "install",
        message: expect.stringContaining("updater preparation failed"),
      },
    });
    expect(canInstallAppUpdate(result.state)).toBe(true);
  });

  test("commits a failed install before surfacing its logging failure", async () => {
    const persistenceError = new Error("openducktor.logs.append failed");
    const { adapter, service } = await createDownloadedService({
      logger: {
        error: async () => {
          throw persistenceError;
        },
        info: async () => {},
        warn: async () => {},
      },
    });
    adapter.onPrepareInstall = () => {
      throw new Error("updater preparation failed");
    };

    await expect(service.install()).rejects.toBe(persistenceError);

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      error: {
        operation: "install",
        message: expect.stringContaining("updater preparation failed"),
      },
    });
    expect(canInstallAppUpdate(service.getState())).toBe(true);
  });

  test("does not start the install handoff after disposal begins", async () => {
    let finishPreparation: () => void = () => {};
    const installDownloadedUpdate = mock(async () => {});
    const { adapter, service } = await createDownloadedService({ installDownloadedUpdate });
    adapter.onPrepareInstall = () =>
      new Promise<void>((resolve) => {
        finishPreparation = resolve;
      });

    const installResult = service.install();
    await Promise.resolve();
    await service.dispose();
    finishPreparation();

    await expect(installResult).resolves.toMatchObject({
      accepted: false,
      rejection: { code: "updater_unavailable", operation: "install" },
    });
    expect(installDownloadedUpdate).not.toHaveBeenCalled();
    expect(adapter.installCalls).toHaveLength(0);
  });

  test("publishes install requested before shutdown completes and rejects duplicate surfaces", async () => {
    let finishShutdown: () => void = () => {};
    const { adapter, service } = await createDownloadedService({
      installDownloadedUpdate: async (installHandoff) => {
        await new Promise<void>((resolve) => {
          finishShutdown = resolve;
        });
        await installHandoff();
      },
    });
    const promptStates: AppUpdateState[] = [];
    const settingsStates: AppUpdateState[] = [];
    service.subscribe((state) => promptStates.push(state));
    service.subscribe((state) => settingsStates.push(state));

    const installResultPromise = service.install();
    await Promise.resolve();
    const duplicateResult = await service.install();

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      installRequested: true,
    });
    expect(canInstallAppUpdate(service.getState())).toBe(false);
    expect(promptStates.at(-1)).toMatchObject({ installRequested: true });
    expect(settingsStates.at(-1)).toMatchObject({ installRequested: true });
    expect(duplicateResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "busy",
        operation: "install",
      },
      state: {
        status: "downloaded",
        installRequested: true,
      },
    });

    finishShutdown();
    await installResultPromise;

    expect(adapter.installCalls).toHaveLength(1);
  });

  test("blocks automatic checks after install handoff but allows manual terminal recovery", async () => {
    const { adapter, service } = await createDownloadedService();
    await service.install();

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      installRequested: true,
    });

    adapter.nextCheckResult = availableUpdate("0.4.4");

    const checkResult = await service.check({ initiator: "settings" });

    expect(checkResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "busy",
        operation: "check",
      },
      state: {
        status: "downloaded",
        availableVersion: "0.4.3",
        installRequested: true,
      },
    });
    expect(adapter.checkCalls).toBe(1);

    adapter.emit("error", new Error("native install failed"));

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      installRetryDisabled: true,
      error: {
        code: "install_failed",
        operation: "install",
      },
    });

    const backgroundCheckResult = await service.check({ initiator: "background" });

    expect(backgroundCheckResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "busy",
        operation: "check",
      },
      state: {
        status: "downloaded",
        availableVersion: "0.4.3",
        installRetryDisabled: true,
      },
    });
    expect(adapter.checkCalls).toBe(1);

    adapter.nextCheckResult = availableUpdate("0.4.4");

    const terminalCheckResult = await service.check({ initiator: "settings" });

    expect(terminalCheckResult).toMatchObject({
      accepted: true,
      state: {
        status: "available",
        availableVersion: "0.4.4",
        checkInitiator: "settings",
      },
    });
    expect(adapter.checkCalls).toBe(2);
  });

  test("treats delayed updater handoff errors as terminal for the process", async () => {
    const { adapter, service } = await createDownloadedService();

    const firstResult = await service.install();
    const duplicateResult = await service.install();

    expect(firstResult).toMatchObject({
      accepted: true,
      state: {
        status: "downloaded",
        availableVersion: "0.4.3",
        installRequested: true,
      },
    });
    expect(duplicateResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "invalid_state",
        operation: "install",
      },
    });
    expect(adapter.installCalls).toHaveLength(1);

    adapter.emit("error", new Error("native install failed"));

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      installRetryDisabled: true,
      error: {
        code: "install_failed",
        message: "native install failed Quit and reopen OpenDucktor before trying again.",
        operation: "install",
      },
    });
    expect(canInstallAppUpdate(service.getState())).toBe(false);

    const retryResult = await service.install();

    expect(retryResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "invalid_state",
        operation: "install",
      },
    });
    expect(adapter.installCalls).toHaveLength(1);
  });

  test("turns macOS signature mismatches into manual update guidance", async () => {
    const { adapter, service } = await createDownloadedService({ platform: "darwin" }, "0.5.0");
    await service.install();

    adapter.emit(
      "error",
      new Error(
        "Code signature at URL file:///Users/example/Library/Caches/com.openducktor.app.ShipIt/update/OpenDucktor.app/ did not pass validation: code failed to satisfy specified code requirement(s)",
      ),
    );

    const state = service.getState();
    expect(state).toMatchObject({
      status: "downloaded",
      availableVersion: "0.5.0",
      installRetryDisabled: true,
      error: {
        code: "incompatible_app_signature",
        message:
          "This installation cannot verify the signed update because it was installed without a compatible macOS signature. Download and install the latest signed release manually. Automatic updates will work after that.",
        operation: "install",
      },
    });
    expect(canInstallAppUpdate(state)).toBe(false);
  });

  test("does not classify macOS signature messages on other platforms", async () => {
    const { adapter, service } = await createDownloadedService({ platform: "win32" }, "0.5.0");
    await service.install();

    adapter.emit(
      "error",
      new Error(
        "Code signature at URL C:/OpenDucktor did not pass validation: code failed to satisfy specified code requirement(s)",
      ),
    );

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      installRetryDisabled: true,
      error: {
        code: "install_failed",
        operation: "install",
      },
    });
  });

  test("keeps terminal install failure stable after later updater errors", async () => {
    const { adapter, service } = await createDownloadedService();
    await service.install();

    adapter.emit("error", new Error("native install failed"));
    adapter.emit("error", new Error("native install still failed"));

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      installRetryDisabled: true,
      error: {
        code: "install_failed",
        message: "native install failed Quit and reopen OpenDucktor before trying again.",
        operation: "install",
      },
    });
    expect(canInstallAppUpdate(service.getState())).toBe(false);
    expect(canDownloadAppUpdate(service.getState())).toBe(false);
  });

  test("owns rejected warning logs emitted by synchronous updater callbacks", async () => {
    const persistenceError = new Error("openducktor.logs.append failed");
    const fatalErrors: unknown[] = [];
    const { adapter, service } = await createDownloadedService({
      logger: {
        error() {},
        info() {},
        warn: async () => {
          throw persistenceError;
        },
      },
      onFatalError: (cause) => {
        fatalErrors.push(cause);
      },
    });
    await service.install();
    adapter.emit("error", new Error("native install failed"));

    adapter.emit("error", new Error("native install still failed"));

    await expect(service.dispose()).rejects.toBe(persistenceError);
    expect(fatalErrors).toEqual([persistenceError]);
  });

  test("preserves detached logging and updater disposal failures together", async () => {
    const persistenceError = new Error("openducktor.logs.append failed");
    const adapterDisposeError = new Error("updater adapter dispose failed");
    const { adapter, service } = await createDownloadedService({
      logger: {
        error() {},
        info() {},
        warn: async () => {
          throw persistenceError;
        },
      },
    });
    adapter.dispose = async () => {
      adapter.disposeCalls += 1;
      throw adapterDisposeError;
    };
    await service.install();
    adapter.emit("error", new Error("native install failed"));
    adapter.emit("error", new Error("native install still failed"));

    await expect(service.dispose()).rejects.toMatchObject({
      _tag: "ElectronLifecycleError",
      operation: "electron.app-update.dispose",
      details: {
        failures: [persistenceError, adapterDisposeError],
      },
    });
  });

  test("host shutdown failures disable same-process install retry", async () => {
    const { adapter, service } = await createDownloadedService({
      installDownloadedUpdate: async () => {
        throw new ElectronLifecycleError({
          operation: "electron.main.shutdown-host-before-run",
          message: "OpenDucktor host shutdown failed before the requested shutdown action.",
          reason: "app-update-install",
        });
      },
    });

    const result = await service.install();

    expect(result).toMatchObject({
      accepted: true,
      state: {
        status: "downloaded",
        availableVersion: "0.4.3",
        installRetryDisabled: true,
        error: {
          code: "install_failed",
          message:
            "OpenDucktor host shutdown failed before the requested shutdown action. Quit and reopen OpenDucktor before trying again.",
          operation: "install",
        },
      },
    });
    expect(canInstallAppUpdate(result.state)).toBe(false);

    const retryResult = await service.install();

    expect(retryResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "invalid_state",
        operation: "install",
      },
      state: {
        status: "downloaded",
        installRetryDisabled: true,
      },
    });
    expect(adapter.installCalls).toEqual([]);
  });

  test("synchronous Linux updater handoff errors are terminal for the process", async () => {
    const { adapter, service } = await createDownloadedService({
      appImagePath: "/opt/OpenDucktor.AppImage",
      platform: "linux",
      installDownloadedUpdate: async (installHandoff) => {
        await installHandoff();
        adapter.emit("error", new Error("AppImage install handoff failed"));
      },
    });

    const result = await service.install();

    expect(result.state).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      installRetryDisabled: true,
      error: {
        code: "install_failed",
        message: "AppImage install handoff failed Quit and reopen OpenDucktor before trying again.",
        operation: "install",
      },
    });
    expect(canInstallAppUpdate(result.state)).toBe(false);
  });

  test("allows manual checks after retryable install failures while keeping background blocked", async () => {
    const { adapter, service } = await createDownloadedService({ platform: "win32" });
    adapter.onPrepareInstall = () => {
      throw new Error("updater preparation failed");
    };

    await service.install();

    expect(service.getState()).toMatchObject({
      status: "downloaded",
      availableVersion: "0.4.3",
      error: {
        code: "install_failed",
        message: "updater preparation failed",
        operation: "install",
      },
    });
    expect(canInstallAppUpdate(service.getState())).toBe(true);

    const backgroundCheckResult = await service.check({ initiator: "background" });

    expect(backgroundCheckResult).toMatchObject({
      accepted: false,
      rejection: {
        code: "busy",
        operation: "check",
      },
      state: {
        status: "downloaded",
        availableVersion: "0.4.3",
      },
    });
    expect(adapter.checkCalls).toBe(1);

    adapter.nextCheckResult = availableUpdate("0.4.4");

    const recoveryCheckResult = await service.check({ initiator: "settings" });

    expect(recoveryCheckResult).toMatchObject({
      accepted: true,
      state: {
        status: "available",
        availableVersion: "0.4.4",
        checkInitiator: "settings",
      },
    });
    expect(adapter.checkCalls).toBe(2);
  });
});
