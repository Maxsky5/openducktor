import { type PropsWithChildren, type ReactElement, useCallback, useMemo, useState } from "react";
import type { SettingsDeepLink } from "./settings-deep-link";
import { SettingsDialog } from "./settings-dialog-loader";
import { SettingsModalContext, useSettingsModal } from "./settings-modal-context";
import { INITIAL_NAVIGATION, type Navigation } from "./settings-modal-open-state";
import { SettingsModalOpenButton } from "./settings-modal-trigger";
import { useSettingsModalRequests } from "./use-settings-modal-requests";

export { useSettingsModal } from "./settings-modal-context";

type SettingsModalProps = {
  triggerClassName?: string;
  triggerIconOnly?: boolean;
  triggerLabel?: string;
  deepLink?: SettingsDeepLink;
};

/** The button that opens Settings, on the target of `deepLink` when it has one. */
export function SettingsModal({
  triggerClassName,
  triggerIconOnly = false,
  triggerLabel = "Settings",
  deepLink,
}: SettingsModalProps): ReactElement {
  const { openSettings } = useSettingsModal();
  return (
    <SettingsModalOpenButton
      className={triggerClassName}
      iconOnly={triggerIconOnly}
      label={triggerLabel}
      onClick={() => openSettings(deepLink && { deepLink })}
    />
  );
}

export function SettingsModalProvider({ children }: PropsWithChildren): ReactElement {
  const { activeRequest, openSettings, closeSettings } = useSettingsModalRequests();
  const [navigation, setNavigation] = useState(INITIAL_NAVIGATION);
  const closeDialog = useCallback(
    (next: Navigation): void => {
      setNavigation(next);
      closeSettings();
    },
    [closeSettings],
  );

  const contextValue = useMemo(() => ({ openSettings }), [openSettings]);

  return (
    <SettingsModalContext.Provider value={contextValue}>
      {children}
      {activeRequest ? (
        <SettingsDialog
          key={activeRequest.id}
          opener={activeRequest.trigger}
          initialNavigation={navigation}
          deepLink={activeRequest.deepLink}
          onClose={closeDialog}
        />
      ) : null}
    </SettingsModalContext.Provider>
  );
}
