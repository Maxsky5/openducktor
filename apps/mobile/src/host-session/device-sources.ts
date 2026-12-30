import { createNetworkSource } from "./device-network-source";
import * as Network from "expo-network";
import { AppState, type AppStateStatus } from "react-native";
import type {
  AppActivity,
  AppActivitySource,
  DeviceNetwork,
  DeviceNetworkSource,
} from "./lifecycle-controller";

// iOS reports `inactive` during the app switcher and system sheets. The app keeps working then.
// Only draft writes count `inactive` as hidden, through `draftFlushVisibility`.
const activityOf = (status: AppStateStatus | string | null | undefined): AppActivity =>
  status === "background" ? "background" : "foreground";

export const appActivitySource: AppActivitySource = {
  current: () => activityOf(AppState.currentState),
  subscribe(listener) {
    const subscription = AppState.addEventListener("change", (status) =>
      listener(activityOf(status)),
    );
    return () => subscription.remove();
  },
};

const networkOf = (state: Network.NetworkState): DeviceNetwork => ({
  // An unknown link counts as connected; protected networks can lack internet access.
  isConnected: state.isConnected !== false,
  type: state.type ?? Network.NetworkStateType.UNKNOWN,
});

export const createDeviceNetworkSource = (): DeviceNetworkSource =>
  createNetworkSource(
    async () => networkOf(await Network.getNetworkStateAsync()),
    (changed) => Network.addNetworkStateListener((event) => changed(networkOf(event))),
  );
