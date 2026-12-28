import { browserDraftFiles } from "./browser-draft-files";

// The browser test calls the store on the page, because it needs the IndexedDB of a real browser.
Object.assign(window, {
  draftFiles: {
    write: (key: string, name: string, bytes: number[]) =>
      browserDraftFiles.write(key, new File([new Uint8Array(bytes)], name)),
    read: async (key: string, name: string, mime?: string) => {
      const file = await browserDraftFiles.read(key, { name, ...(mime && { mime }) });
      if (!(file instanceof File)) throw new Error("The store must return a browser file.");
      return {
        name: file.name,
        type: file.type,
        bytes: [...new Uint8Array(await file.arrayBuffer())],
      };
    },
    remove: browserDraftFiles.remove,
  },
});
document.querySelector("#fixture")?.setAttribute("data-ready", "");
