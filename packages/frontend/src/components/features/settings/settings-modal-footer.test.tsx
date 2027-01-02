import { describe, expect, mock, test } from "bun:test";
import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { SettingsModalFooter } from "./settings-modal-footer";

const saveState = {
  isSaving: false,
  isLoadingSettings: false,
  hasSnapshotDraft: true,
  hasUnsavedChanges: false,
  settingsError: null,
  isLoadingRuntimeConfiguration: false,
};

const validationSummary = {
  worktreeCopyPathErrorCount: 0,
  runtimeProfileErrorCount: 0,
  claudeSettingsError: null,
  openCodePermissionErrorCount: 0,
  promptPlaceholderErrorCount: 0,
  promptPlaceholderErrorPlace: null,
  customAgentRoleFieldErrorCount: 0,
  reusablePromptFieldErrorCount: 0,
  runtimeAvailabilityErrorCount: 0,
  hasUnacknowledgedCodexDangerousSettings: false,
};

type FooterProps = Parameters<typeof SettingsModalFooter>[0];

const invalid = (errors: Partial<FooterProps["validationSummary"]>) => ({
  validationSummary: { ...validationSummary, ...errors },
});

const renderFooter = (overrides: Partial<FooterProps> = {}) => {
  return render(
    createElement(SettingsModalFooter, {
      saveState,
      validationSummary,
      errors: { saveError: null, catalogError: null, runtimeExecutablesError: null },
      location: { section: "repositories", repositorySection: "configuration" },
      onCancel: () => {},
      onSave: () => {},
      ...overrides,
    }),
  );
};

describe("SettingsModalFooter", () => {
  test.each(["runners", "models"] as const)(
    "keeps Save available for edits made before opening %s",
    (section) => {
      const location = { section, repositorySection: "configuration" } as const;
      const clean = renderFooter({ location });
      try {
        expect(screen.queryByRole("button")).toBeNull();
      } finally {
        clean.unmount();
      }
      const pending = renderFooter({
        location,
        saveState: { ...saveState, hasUnsavedChanges: true },
      });
      try {
        expect(screen.getByRole("button", { name: "Save settings" })).toHaveProperty(
          "disabled",
          false,
        );
        expect(screen.getByRole("button", { name: "Cancel" })).toBeDefined();
      } finally {
        pending.unmount();
      }
    },
  );

  test("names the place of the first prompt placeholder error, so the user can find it", () => {
    const promptPlaceholderErrorPlace = "Fix Kickoff (Bug Triage, System prompts)";
    const one = renderFooter(
      invalid({ promptPlaceholderErrorPlace, promptPlaceholderErrorCount: 1 }),
    );
    try {
      expect(
        screen.getByText("Fix the placeholder error in Fix Kickoff (Bug Triage, System prompts)."),
      ).toBeTruthy();
    } finally {
      one.unmount();
    }
    const two = renderFooter(
      invalid({ promptPlaceholderErrorPlace, promptPlaceholderErrorCount: 2 }),
    );
    try {
      expect(
        screen.getByText(
          "Fix 2 prompt placeholder errors. The first is in Fix Kickoff (Bug Triage, System prompts).",
        ),
      ).toBeTruthy();
    } finally {
      two.unmount();
    }
  });

  test("closes remote control without offering an unrelated settings save", () => {
    const close = mock(() => {});
    const save = mock(() => {});
    const view = renderFooter({
      location: { section: "remote-access", repositorySection: "configuration" },
      onCancel: close,
      onSave: save,
    });
    try {
      expect(screen.queryByRole("button", { name: /save settings/i })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(close).toHaveBeenCalledTimes(1);
      expect(save).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
  });
  test.each([null, "Save failed"])(
    "preserves message priority and independent query errors with save error %s",
    (saveError) => {
      const renderer = renderFooter({
        location: { section: "runtimes", repositorySection: "configuration" },
        validationSummary: {
          ...validationSummary,
          promptPlaceholderErrorCount: 1,
          customAgentRoleFieldErrorCount: 2,
          reusablePromptFieldErrorCount: 3,
          runtimeAvailabilityErrorCount: 4,
          hasUnacknowledgedCodexDangerousSettings: true,
        },
        errors: {
          saveError,
          catalogError: "Catalog unavailable",
          runtimeExecutablesError: "Check failed",
        },
      });
      try {
        expect(screen.getByText("Could not load runtimes: Catalog unavailable")).toBeTruthy();
        expect(screen.getByText("Runtime executable check failed: Check failed")).toBeTruthy();
        expect(screen.getByRole("button", { name: "Save settings" }).hasAttribute("disabled")).toBe(
          true,
        );
        if (saveError) {
          expect(screen.getByText(saveError)).toBeTruthy();
          expect(screen.queryByText("2 custom role field errors.")).toBeNull();
          expect(screen.queryByText("1 prompt placeholder error.")).toBeNull();
        } else {
          expect(screen.getByText("2 custom role field errors.")).toBeTruthy();
          expect(screen.getByText("1 prompt placeholder error.")).toBeTruthy();
        }
        expect(screen.queryByText("3 reusable prompt field errors.")).toBeNull();
      } finally {
        renderer.unmount();
      }
    },
  );

  test.each<[Partial<FooterProps>, string | null]>([
    [invalid({ customAgentRoleFieldErrorCount: 2 }), "2 custom role field errors."],
    [
      invalid({ worktreeCopyPathErrorCount: 2 }),
      "Fix 2 paths in Files copied to worktrees before saving.",
    ],
    [invalid({ reusablePromptFieldErrorCount: 1 }), "1 reusable prompt field error."],
    [invalid({ runtimeAvailabilityErrorCount: 2 }), "2 runtime executable errors."],
    [
      invalid({ hasUnacknowledgedCodexDangerousSettings: true }),
      "Confirm the Codex safety acknowledgement before saving.",
    ],
    [
      {
        location: { section: "runtimes", repositorySection: "configuration" },
        errors: { saveError: null, catalogError: "Failed", runtimeExecutablesError: null },
      },
      "Could not load runtimes: Failed",
    ],
    [
      {
        location: { section: "runtimes", repositorySection: "configuration" },
        errors: { saveError: null, catalogError: null, runtimeExecutablesError: "Failed" },
      },
      "Runtime executable check failed: Failed",
    ],
    [{ saveState: { ...saveState, isLoadingRuntimeConfiguration: true } }, null],
  ])("disables save for %j", (overrides, message) => {
    const renderer = renderFooter(overrides);
    try {
      expect(screen.getByRole("button", { name: "Save settings" })).toHaveProperty(
        "disabled",
        true,
      );
      if (message) expect(screen.getByText(message)).toBeTruthy();
    } finally {
      renderer.unmount();
    }
  });

  test("keeps Cancel left and Save settings right", () => {
    const renderer = renderFooter();
    try {
      const cancel = screen.getByRole("button", { name: "Cancel" });
      const save = screen.getByRole("button", { name: "Save settings" });
      const footer = cancel.closest('[data-slot="dialog-footer"]');
      expect(footer).not.toBeNull();
      expect(save.closest('[data-slot="dialog-footer"]')).toBe(footer);
      expect(footer?.classList.contains("justify-between")).toBe(true);
      expect(footer?.classList.contains("justify-start")).toBe(false);
    } finally {
      renderer.unmount();
    }
  });

  test("uses the same save and cancel controls for custom roles", () => {
    const renderer = renderFooter({
      location: { section: "custom-agent-roles", repositorySection: "configuration" },
    });
    try {
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Save settings" })).toBeTruthy();
    } finally {
      renderer.unmount();
    }
  });

  test("keeps multiline save failures readable", () => {
    const renderer = renderFooter({
      errors: {
        saveError: 'theme: Invalid option (found "blue")\ntags: Too small (found array)',
        catalogError: null,
        runtimeExecutablesError: null,
      },
    });

    try {
      const message = screen.getByText(/theme: Invalid option/);
      expect(message.textContent).toContain("\n");
      expect(message.className).toContain("whitespace-pre-wrap");
      expect(message.className).toContain("break-words");
    } finally {
      renderer.unmount();
    }
  });
});
