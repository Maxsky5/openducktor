import type { PromptView } from "./settings-prompt-owners";
import {
  useSettingsModalRequests,
  type SettingsModalOpenRequest,
} from "./use-settings-modal-requests";
import { SettingsConfirmationDialogs, SettingsRefreshErrorAlert } from "./settings-modal-dialogs";
import type { RuntimeKind } from "@openducktor/contracts";
import { X } from "lucide-react";
import {
  type PropsWithChildren,
  type ReactElement,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { returnFocusOnClose } from "@/components/ui/open-dialogs";
import type { SettingsContentFocusRequest, SettingsDeepLink } from "./settings-deep-link";
import {
  SETTINGS_DESCRIPTION,
  type RepositorySectionId,
  type SettingsSectionId,
} from "./settings-modal-constants";
import { SettingsModalContent } from "./settings-modal-content";
import { SettingsModalFooter } from "./settings-modal-footer";
import { isSettingsInteractionDisabled, settingsSectionPresentation } from "./settings-modal-model";
import {
  INITIAL_NAVIGATION,
  getOpenState,
  type Navigation,
  selectRepositorySection,
  selectSection,
} from "./settings-modal-open-state";
import { SettingsSectionPicker, SettingsSidebar } from "./settings-modal-sidebars";
import { SettingsModalOpenButton, SettingsModalTrigger } from "./settings-modal-trigger";
import type { SettingsWorkspaceSelectionPolicy } from "./settings-workspace-selection";
import {
  type SettingsModalController,
  useSettingsModalController,
} from "./use-settings-modal-controller";
import { type ShortcutDraft, ShortcutDraftContext, useShortcutDraft } from "./use-shortcut-draft";

import {
  SettingsDialogHandoffContext,
  SettingsModalContext,
  type SettingsDialogHandoff,
} from "./settings-modal-context";

export { useSettingsModal } from "./settings-modal-context";

type SettingsModalProps = {
  triggerClassName?: string;
  triggerIconOnly?: boolean;
  triggerSize?: "default" | "sm" | "lg" | "icon";
  triggerLabel?: string;
  deepLink?: SettingsDeepLink;
  onOpenChange?: (open: boolean) => void;
};

export function SettingsModal(props: SettingsModalProps): ReactElement {
  const context = useContext(SettingsModalContext);
  if (!context) return <LocalSettingsModal {...props} />;

  const request: SettingsModalOpenRequest = {};
  if (props.deepLink) request.deepLink = props.deepLink;
  if (props.onOpenChange) request.onOpenChange = props.onOpenChange;

  return (
    <SettingsModalOpenButton
      className={props.triggerClassName}
      iconOnly={props.triggerIconOnly ?? false}
      label={props.triggerLabel ?? "Settings"}
      size={props.triggerSize ?? (props.triggerIconOnly ? "icon" : "sm")}
      onClick={() => context.openSettings(request)}
    />
  );
}

export function SettingsModalProvider({ children }: PropsWithChildren): ReactElement {
  const { activeRequest, openSettings, handleOpenChange } = useSettingsModalRequests();
  const [navigation, setNavigation] = useState(INITIAL_NAVIGATION);
  const handleDialogOpenChange = useCallback(
    (open: boolean, next: Navigation): void => {
      if (!open) setNavigation(next);
      handleOpenChange(open);
    },
    [handleOpenChange],
  );

  const contextValue = useMemo(() => ({ openSettings }), [openSettings]);

  return (
    <SettingsModalContext.Provider value={contextValue}>
      {children}
      {activeRequest ? (
        <SettingsDialog
          key={activeRequest.id}
          open
          focusReturn={{ kind: "opener", element: activeRequest.trigger }}
          initialNavigation={navigation}
          deepLink={activeRequest.deepLink}
          onOpenChange={handleDialogOpenChange}
        />
      ) : null}
    </SettingsModalContext.Provider>
  );
}

function LocalSettingsModal({
  triggerClassName,
  triggerIconOnly = false,
  triggerSize = triggerIconOnly ? "icon" : "sm",
  triggerLabel = "Settings",
  deepLink,
  onOpenChange,
}: SettingsModalProps): ReactElement {
  const [open, setOpen] = useState(false);
  const handleOpenChange = useCallback(
    (nextOpen: boolean): void => {
      setOpen(nextOpen);
      onOpenChange?.(nextOpen);
    },
    [onOpenChange],
  );

  return (
    <SettingsDialog
      open={open}
      focusReturn={TRIGGER_FOCUS_RETURN}
      deepLink={deepLink}
      onOpenChange={handleOpenChange}
    >
      <SettingsModalTrigger
        className={triggerClassName}
        iconOnly={triggerIconOnly}
        label={triggerLabel}
        size={triggerSize}
      />
    </SettingsDialog>
  );
}

/**
 * Where Settings returns the focus on close. `trigger`: the Radix trigger of `LocalSettingsModal`
 * gets it, and Settings has no handoff. `opener`: the shared Settings returns it to the element
 * that opened Settings, or gives that element to a dialog that opens in its place. `element` is
 * `null` when no element had the focus.
 */
type SettingsFocusReturn = { kind: "trigger" } | { kind: "opener"; element: HTMLElement | null };

const TRIGGER_FOCUS_RETURN: SettingsFocusReturn = { kind: "trigger" };

type SettingsDialogProps = {
  children?: ReactNode;
  deepLink?: SettingsDeepLink | undefined;
  focusReturn: SettingsFocusReturn;
  initialNavigation?: Navigation;
  onOpenChange: (open: boolean, navigation: Navigation) => void;
  open: boolean;
};

type SettingsDialogHandoffState = {
  handoff: SettingsDialogHandoff | null;
  onCloseAutoFocus: ((event: Event) => void) | undefined;
};

/**
 * The handoff of the shared Settings to a dialog that opens in its place, and the focus return of
 * Settings. The next dialog returns the focus to the opener, so Settings must not move it first.
 */
function useSettingsDialogHandoffState(
  focusReturn: SettingsFocusReturn,
  close: () => void,
): SettingsDialogHandoffState {
  const handedOffRef = useRef(false);
  const hasOpener = focusReturn.kind === "opener";
  const opener = hasOpener ? focusReturn.element : null;
  return useMemo(() => {
    if (!hasOpener) return { handoff: null, onCloseAutoFocus: undefined };
    return {
      handoff: (openDialog) => {
        handedOffRef.current = true;
        openDialog(opener);
        close();
      },
      onCloseAutoFocus: returnFocusOnClose(() => (handedOffRef.current ? null : opener)),
    };
  }, [close, hasOpener, opener]);
}

function isSettingsPreparing(open: boolean, controller: SettingsModalController): boolean {
  return open && controller.isLoadingSettings && controller.snapshotDraft === null;
}

function buildSettingsFooterProps(
  controller: SettingsModalController,
  form: SettingsFormHandle,
  navigation: Navigation,
) {
  return {
    saveState: {
      isSaving: form.isSaving,
      isLoadingSettings: controller.isLoadingSettings,
      hasSnapshotDraft: Boolean(controller.snapshotDraft),
      settingsError: controller.settingsError,
      isLoadingRuntimeConfiguration:
        controller.isLoadingRuntimeDefinitions || controller.isLoadingRuntimeExecutables,
    },
    validationSummary: {
      openCodePermissionErrorCount: controller.openCodePermissionErrorCount,
      customAgentRoleFieldErrorCount: controller.customAgentRoleValidationState.totalErrorCount,
      worktreeCopyPathErrorCount: controller.worktreeCopyPathErrorCount,
      promptPlaceholderErrorCount: controller.promptValidationState.totalErrorCount,
      promptPlaceholderErrorPlace: controller.promptValidationState.firstErrorPlace,
      reusablePromptFieldErrorCount: controller.reusablePromptValidationState.totalErrorCount,
      runtimeAvailabilityErrorCount: controller.runtimeAvailabilityValidationState.totalErrorCount,
      runtimeProfileErrorCount: controller.runtimeProfiles.validation.totalErrorCount,
      claudeSettingsError: controller.claudeSettingsSaveError,
      hasUnacknowledgedCodexDangerousSettings: controller.hasUnacknowledgedCodexDangerousSettings,
    },
    errors: {
      saveError: form.saveError,
      catalogError: controller.runtimeDefinitionsError,
      runtimeExecutablesError: controller.runtimeExecutablesError,
    },
    location: {
      section: navigation.section,
      repositorySection: navigation.repositorySection,
    },
  };
}

function SettingsDialog({
  children,
  deepLink,
  initialNavigation = INITIAL_NAVIGATION,
  focusReturn,
  onOpenChange,
  open,
}: SettingsDialogProps): ReactElement {
  const initial = getOpenState(deepLink, initialNavigation);
  const [workspaceSelectionPolicy, setWorkspaceSelectionPolicy] = useState<
    SettingsWorkspaceSelectionPolicy | undefined
  >(initial.workspaceSelectionPolicy);
  const [focusRequest, setFocusRequest] = useState<SettingsContentFocusRequest | null>(
    initial.focusRequest,
  );
  const [navigation, setNavigation] = useState<Navigation>(initial.navigation);
  const handleRuntimeAvailabilityError = useCallback((runtimeKind: RuntimeKind): void => {
    setNavigation((current) => ({ ...current, section: "runtimes" }));
    setFocusRequest({ kind: "runtime-executable", runtimeKind });
  }, []);
  const controller = useSettingsModalController({
    open,
    section: navigation.section,
    workspaceSelectionPolicy,
    onRuntimeAvailabilityError: handleRuntimeAvailabilityError,
  });
  // Keyboard shortcuts have their own host API, so their draft saves after the settings snapshot.
  const shortcutDraft = useShortcutDraft();
  const isPreparing = isSettingsPreparing(open, controller);
  const isInteractionDisabled = isSettingsInteractionDisabled(controller) || shortcutDraft.saving;
  const sectionPresentation = settingsSectionPresentation(
    navigation.section,
    isPreparing,
    isInteractionDisabled,
    controller.settingsError,
  );

  const handleSectionChange = (section: SettingsSectionId): void => {
    setNavigation((current) => selectSection(current, section));
  };

  const handleRepositorySectionChange = (repositorySection: RepositorySectionId): void => {
    setNavigation((current) => selectRepositorySection(current, repositorySection));
  };

  const handleGlobalPromptViewChange = (globalPromptView: PromptView): void => {
    setNavigation((current) => ({ ...current, globalPromptView }));
  };

  const handleRepoPromptViewChange = (repoPromptView: PromptView): void => {
    setNavigation((current) => ({ ...current, repoPromptView }));
  };

  const handleSelectedReusablePromptIdChange = (selectedReusablePromptId: string | null): void => {
    setNavigation((current) => ({ ...current, selectedReusablePromptId }));
  };

  const clearFocusRequest = useCallback((request: SettingsContentFocusRequest): void => {
    setFocusRequest((current) => (current === request ? null : current));
  }, []);

  const close = useCallback((): void => {
    setWorkspaceSelectionPolicy(undefined);
    setFocusRequest(null);
    onOpenChange(false, navigation);
  }, [navigation, onOpenChange]);

  const form = settingsForm(controller, shortcutDraft, close);
  const footerProps = buildSettingsFooterProps(controller, form, navigation);

  // The shortcut save runs after the settings save, so Settings stays open until both finish.
  const { isSaving } = form;
  const { retainDraft } = controller;
  const dismiss = useCallback((): void => {
    if (isSaving) return;
    retainDraft();
    close();
  }, [close, isSaving, retainDraft]);

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      dismiss();
      return;
    }

    const next = getOpenState(deepLink, navigation);
    setWorkspaceSelectionPolicy(next.workspaceSelectionPolicy);
    setNavigation(next.navigation);
    setFocusRequest(next.focusRequest);
    onOpenChange(true, next.navigation);
  };

  const { handoff, onCloseAutoFocus } = useSettingsDialogHandoffState(focusReturn, dismiss);
  const saveButtonRef = useRef<HTMLButtonElement>(null);
  const sidebar = {
    section: navigation.section,
    disabled: sectionPresentation.sidebarDisabled || sectionPresentation.loading,
    errorCountById: controller.settingsSectionErrorCountById,
    onChange: handleSectionChange,
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {children}

      <DialogContent
        loading={sectionPresentation.loading}
        loadingLabel="Loading settings…"
        motion="instant"
        positionerClassName="grid-cols-1 grid-rows-1 overflow-clip p-0"
        overlayClassName="backdrop-blur-none"
        className="settings-shell h-full max-h-none min-w-0 max-w-none overflow-clip rounded-none border-0 p-0 shadow-none"
        closeButton={null}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={focusActiveSection}
        onEscapeKeyDown={(event) => {
          // The dialog sees Escape before the model search can clear its query.
          if (
            event.target instanceof HTMLInputElement &&
            event.target.value &&
            event.target.closest("[data-profile-model-search]")
          ) {
            event.preventDefault();
          }
        }}
      >
        <DialogHeader className="gap-0 border-b border-border pr-0">
          <div className="electron-titlebar-safe-area flex h-[var(--electron-titlebar-height,3.5rem)] items-center justify-between gap-3 pr-3 pl-5 max-sm:pr-2 max-sm:pl-3">
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription className="sr-only">{SETTINGS_DESCRIPTION}</DialogDescription>
            <SettingsSectionPicker {...sidebar} />
            <DialogClose asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Close settings"
                title="Close settings"
              >
                <X aria-hidden />
              </Button>
            </DialogClose>
          </div>
          <SettingsRefreshErrorAlert
            settingsError={controller.settingsError}
            hasSnapshotDraft={Boolean(controller.snapshotDraft)}
            onRetry={controller.retrySettings}
          />
        </DialogHeader>

        <DialogBody className="min-h-0 flex-1 overflow-clip">
          <div className="grid h-full min-h-0 grid-cols-1 grid-rows-1 md:grid-cols-[minmax(13.75rem,max-content)_minmax(0,1fr)]">
            <SettingsSidebar {...sidebar} />
            <div key={navigation.section} className="settings-pane min-h-0 min-w-0 overflow-y-auto">
              <SettingsDialogHandoffContext.Provider value={handoff}>
                <ShortcutDraftContext value={shortcutDraft}>
                  <SettingsModalContent
                    section={navigation.section}
                    repositorySection={navigation.repositorySection}
                    globalPromptView={navigation.globalPromptView}
                    repoPromptView={navigation.repoPromptView}
                    selectedReusablePromptId={navigation.selectedReusablePromptId}
                    selectedCustomAgentRoleId={navigation.selectedCustomAgentRoleId}
                    onSelectedCustomAgentRoleIdChange={(selectedCustomAgentRoleId) =>
                      setNavigation((current) => ({ ...current, selectedCustomAgentRoleId }))
                    }
                    isInteractionDisabled={isInteractionDisabled}
                    controller={controller}
                    onRepositorySectionChange={handleRepositorySectionChange}
                    onGlobalPromptViewChange={handleGlobalPromptViewChange}
                    onRepoPromptViewChange={handleRepoPromptViewChange}
                    onSelectedReusablePromptIdChange={handleSelectedReusablePromptIdChange}
                    contentFocusRequest={focusRequest}
                    onContentFocusRequestHandled={clearFocusRequest}
                  />
                </ShortcutDraftContext>
              </SettingsDialogHandoffContext.Provider>
            </div>
          </div>
        </DialogBody>

        <SettingsModalFooter
          saveButtonRef={saveButtonRef}
          saveState={footerProps.saveState}
          validationSummary={footerProps.validationSummary}
          errors={footerProps.errors}
          location={footerProps.location}
          onCancel={form.cancel}
          onSave={form.save}
        />
      </DialogContent>
      <SettingsConfirmationDialogs
        onCloseAutoFocus={(event) => {
          if (document.activeElement !== document.body) return;
          event.preventDefault();
          saveButtonRef.current?.focus();
        }}
        runner={controller.machine.runner}
        profileConfirmEntries={controller.runtimeProfiles.confirmEntries}
        onConfirmProfileConfirm={controller.runtimeProfiles.confirm}
        onCancelProfileConfirm={controller.runtimeProfiles.cancelConfirm}
        runtimeProfiles={controller.runtimeProfiles.draft}
        runtimeReview={controller.runtimeReview}
        onConfirmRuntimeReview={controller.confirmRuntimeReview}
        onCancelRuntimeReview={controller.cancelRuntimeReview}
      />
    </Dialog>
  );
}

/** Opening on a section, such as from a deep link, focuses that section rather than the first. */
const focusActiveSection = (event: Event): void => {
  const content = event.currentTarget;
  if (!(content instanceof HTMLElement)) return;
  const active = content.querySelector<HTMLElement>('[aria-current="page"]');
  if (!active?.getClientRects().length) return;
  event.preventDefault();
  active.focus();
};

type SettingsFormHandle = {
  isSaving: boolean;
  saveError: string | null;
  save: () => void;
  cancel: () => void;
};

/**
 * Saves or discards the whole Settings form: the settings snapshot, then the keyboard shortcut
 * draft, which has its own host API. The dialog closes only when both saved.
 */
function settingsForm(
  controller: Pick<SettingsModalController, "submit" | "discardDraft" | "isSaving" | "saveError">,
  shortcuts: ShortcutDraft,
  close: () => void,
): SettingsFormHandle {
  return {
    isSaving: controller.isSaving || shortcuts.saving,
    saveError: controller.saveError ?? shortcuts.saveError,
    save: () => {
      void controller
        .submit()
        .then((saved) => saved && shortcuts.save())
        .then((saved) => {
          if (saved) close();
        });
    },
    cancel: () => {
      controller.discardDraft();
      shortcuts.discard();
      close();
    },
  };
}
