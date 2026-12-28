import { removeHostDraftFiles } from "@openducktor/frontend-core/drafts/draft-files";
import { mobileDraftFiles } from "@/platform/draft-files";
import { createDeviceClientStorage, type DeviceKeyValueStore } from "./device-store";
import * as SecureStore from "expo-secure-store";
import { deleteDeviceAuthorization } from "./remote-authorization-store";
import { createMMKV, type MMKV } from "react-native-mmkv";

/** App records: the saved host list and device preferences. */
export const openAppStore = (): DeviceKeyValueStore => createMMKV({ id: "openducktor.app" });

const hostStoreId = (hostId: string): string => `openducktor.host.${hostId}`;

// react-native-mmkv keeps an AppState listener on each instance that it creates, and
// `deleteMMKV` frees the native store under that listener: the next return to the foreground then
// crashes the app. So each host store opens once, and a store that is open in this process is
// emptied instead of deleted.
const openHostStores = new Map<string, MMKV>();

/** One instance for each saved host, so removing a host removes all its data at once. */
export const openHostStore = (hostId: string): MMKV => {
  const id = hostStoreId(hostId);
  const open = openHostStores.get(id);
  if (open) return open;
  const store = createMMKV({ id });
  openHostStores.set(id, store);
  return store;
};

export const deleteHostStore = async (hostId: string): Promise<void> => {
  const store = openHostStore(hostId);
  await removeHostDraftFiles(createDeviceClientStorage(store), hostId, mobileDraftFiles);
  await deleteDeviceAuthorization(hostId, SecureStore);
  store.clearAll();
  store.trim();
};
