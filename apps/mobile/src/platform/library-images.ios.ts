import { requireNativeModule } from "expo";
import type { LibraryImage } from "./library-images";

const photos = requireNativeModule<{
  pickLibraryImages(multiple: boolean): Promise<LibraryImage[]>;
}>("OpenDucktorLocalFiles");

export const chooseLibraryImages = (multiple: boolean): Promise<LibraryImage[]> =>
  photos.pickLibraryImages(multiple);
