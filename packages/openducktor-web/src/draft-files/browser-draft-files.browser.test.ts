import { afterAll, beforeAll, expect, test } from "bun:test";
import { createTestWebView, serveFixturePage } from "../browser-fixture-page.test-support";

let view: Bun.WebView;
let app: Bun.Server<unknown>;

const openPage = async () => {
  await view.navigate(app.url.href);
  await view.scrollTo("[data-ready]", { timeout: 3_000 });
};

const call = (expression: string) => view.evaluate(`window.draftFiles.${expression}`);

// The browser starts, creates its database, and reloads the page before the tests. A slow computer
// needs more than one second for that work, and the tests measure only the store.
beforeAll(async () => {
  view = createTestWebView();
  app = await serveFixturePage(
    new URL("../../../frontend/src/lib/browser-draft-files.fixture.ts", import.meta.url),
  );
  await openPage();
  await call(`write("draft-1", "shot.png", [0, 137, 255])`);
  await call(`write("draft-2", "notes.txt", [])`);
  await openPage();
}, 30_000);

afterAll(async () => {
  view.close();
  await app.stop(true);
});

/** The error message of a store call. */
const failure = (expression: string) =>
  view.evaluate(`window.draftFiles.${expression}.then(() => null, (error) => error.message)`);

test("a draft file keeps its bytes across a page reload until the draft removes it", async () => {
  // The draft record keeps the name and the type. The store keeps only the bytes.
  expect(await call(`read("draft-1", "renamed.png", "image/png")`)).toEqual({
    name: "renamed.png",
    type: "image/png",
    bytes: [0, 137, 255],
  });
  expect(await call(`read("draft-2", "notes.txt")`)).toEqual({
    name: "notes.txt",
    type: "",
    bytes: [],
  });

  await call(`write("draft-1", "shot.png", [7])`);
  expect(await call(`read("draft-1", "shot.png")`)).toMatchObject({ bytes: [7] });

  await call(`remove("draft-1")`);
  expect(await failure(`read("draft-1", "shot.png")`)).toBe("The file is missing or damaged.");
  expect(await call(`read("draft-2", "notes.txt")`)).toMatchObject({ bytes: [] });
});

test("a file without its bytes reports the loss and does not return an empty file", async () => {
  await view.evaluate(`new Promise((resolve, reject) => {
    const open = indexedDB.open("openducktor-drafts", 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction("attachments", "readwrite");
      transaction.objectStore("attachments").put("damaged", "draft-3");
      transaction.oncomplete = () => { open.result.close(); resolve(null); };
    };
  })`);
  expect(await failure(`read("draft-3", "shot.png")`)).toBe("The file is missing or damaged.");
  await call(`remove("draft-3")`);
});
