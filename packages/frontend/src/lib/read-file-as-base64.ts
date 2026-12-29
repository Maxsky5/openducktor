/** The browser builds the data URL off the main thread, so large files do not block the renderer. */
export const readBlobAsDataUrl = (blob: Blob): Promise<string> =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file."));
    reader.onload = () => {
      if (reader.result && !(reader.result instanceof ArrayBuffer)) resolve(reader.result);
      else reject(new Error("Could not read the file."));
    };
    reader.readAsDataURL(blob);
  });

export const readFileAsBase64 = async (file: File): Promise<string> => {
  const dataUrl = await readBlobAsDataUrl(file);
  // The media type can contain a quoted comma, and base64 never does.
  const comma = dataUrl.lastIndexOf(",");
  if (comma < 0) throw new Error(`Could not encode ${file.name}.`);
  return dataUrl.slice(comma + 1);
};
