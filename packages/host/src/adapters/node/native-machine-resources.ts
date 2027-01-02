import type { MachineResourcesPort } from "../../ports/machine-resources-port";
import { callNative, type ProcessNativeLoader } from "./process-native-module";

export const createNativeMachineResources = (load: ProcessNativeLoader): MachineResourcesPort => ({
  readLoad: () => callNative(load, "machineResources.load", (module) => module.readMachineLoad()),
  readVolume: (path) =>
    callNative(load, "machineResources.volume", (module) => module.readVolume(path)),
  listWslDrives: () =>
    callNative(load, "machineResources.wslDrives", (module) => module.listWslDrives()),
});
