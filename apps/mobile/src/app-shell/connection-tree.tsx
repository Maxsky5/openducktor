import { Modal, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { StyleSheet } from "react-native-unistyles";
import { AppSystemBars, ModalSystemBars } from "@/ui/app-system-bars";
import { useAppTheme } from "@/theme/app-theme-context";
import { usePathname } from "expo-router";
import { routes } from "@/navigation/routes";
import { isRemotePairingFailure } from "@openducktor/host-client/remote";
import { HostPairingForm } from "@/host-session/host-pairing-form";
import { ModalFeedbackHost } from "@/feedback/feedback-host";
import { RunnerTransferDialog } from "@/features/runners/runner-transfer-dialog";
import { ClientConnectionProvider } from "@openducktor/frontend-core/connection/client-connection-react";
import { type PropsWithChildren, type ReactElement, useEffect, useSyncExternalStore } from "react";
import { MobileAppStateProvider } from "@/composition/mobile-app-state-provider";
import { ActiveSessionProvider, CommandGateProvider } from "@/host-session/active-session-context";
import type { ActiveHostSession, RemoteHostSession } from "@/host-session/host-session-owner";
import { useHostSessionOwner } from "./app-services";
import { ResourceFilesProvider } from "@/platform/resource-files-context";
import { clearHostContentCaches } from "@/rich-content/lru-cache";
import { ImageGalleryProvider } from "@/rich-content/images/image-gallery-context";
import { StartupPresentationProvider } from "@/features/session-startup/startup-presentation";
import { StartupProgressHost } from "@/features/session-startup/startup-progress-host";
import { SessionLinksProvider } from "@/features/session/session-links-provider";

/**
 * Everything that belongs to one host connection. The owner unmounts this tree before it disposes
 * the connection, so React effects release their subscriptions first. The unmount also clears the
 * parse, highlight, and size caches of the host content.
 */
export function ConnectionTree({
  session,
  children,
}: PropsWithChildren<{ session: ActiveHostSession }>): ReactElement {
  useEffect(() => clearHostContentCaches, []);
  const onDemoRelease = useDemoRelease(session);
  return (
    <ActiveSessionProvider session={session}>
      <ClientConnectionProvider connection={session.connection}>
        <CommandGateProvider>
          {session.kind === "remote" ? <PairingModal remote={session.remote.remote} /> : null}
          <ResourceFilesProvider connectionKey={session.sessionKey} onRelease={onDemoRelease}>
            <MobileAppStateProvider>
              <ImageGalleryProvider>
                <StartupPresentationProvider>
                  <SessionLinksProvider>{children}</SessionLinksProvider>
                  <StartupProgressHost />
                  <RunnerTransferDialog />
                </StartupPresentationProvider>
              </ImageGalleryProvider>
            </MobileAppStateProvider>
          </ResourceFilesProvider>
        </CommandGateProvider>
      </ClientConnectionProvider>
    </ActiveSessionProvider>
  );
}

/**
 * Tells the owner when the tree of a demo session has released its resources, so it can dispose
 * the demo connection after the views stopped. React runs every cleanup of a removed tree in one
 * pass, so the report waits for the next task, after the last cleanup.
 */
const useDemoRelease = (
  session: ActiveHostSession,
): ((failure: Error | undefined) => void) | undefined => {
  const owner = useHostSessionOwner();
  if (session.kind !== "demo") return undefined;
  return (failure) => {
    setTimeout(() => owner.acknowledgeDemoTreeRelease(session.sessionKey, failure), 0);
  };
};

/**
 * The pairing page over the host content while the host asks for a code. Its route and state reads
 * stay here, so a navigation or status change does not render the whole connection tree.
 */
function PairingModal({
  remote,
}: {
  remote: RemoteHostSession["remote"]["remote"];
}): ReactElement | null {
  const state = useSyncExternalStore(remote.subscribeState, remote.readState, remote.readState);
  if (!isRemotePairingFailure(state.failure?.code)) return null;
  return <ActivePairingModal remote={remote} />;
}

function ActivePairingModal({
  remote,
}: {
  remote: RemoteHostSession["remote"]["remote"];
}): ReactElement {
  const theme = useAppTheme();
  const pathname = usePathname();
  const choosingHost =
    pathname === routes.addHost().pathname || pathname === routes.scanHost().pathname;
  const pairing = !choosingHost;
  return (
    <Modal
      visible={pairing}
      supportedOrientations={["portrait", "portrait-upside-down", "landscape"]}
      onRequestClose={() => {
        void remote.disconnect();
      }}
    >
      <GestureHandlerRootView style={styles.fill}>
        <View style={styles.pairing}>
          <SafeAreaView style={styles.fill}>
            <AppSystemBars icons={theme.scheme === "dark" ? "light" : "dark"} />
            <ModalSystemBars icons={theme.scheme === "dark" ? "light" : "dark"} />
            {pairing ? <HostPairingForm /> : null}
            {pairing ? <ModalFeedbackHost /> : null}
          </SafeAreaView>
        </View>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  fill: { flex: 1 },
  pairing: { flex: 1, backgroundColor: theme.colors.background },
}));
