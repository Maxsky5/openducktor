import { requireNativeModule } from "expo";
import type { LocalFileSystem } from "./local-file-system";

// Expo FileSystem links Quick Look at launch on iOS.
export const localFiles = requireNativeModule<LocalFileSystem>("OpenDucktorLocalFiles");
