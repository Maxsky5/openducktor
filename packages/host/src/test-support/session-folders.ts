import { Effect } from "effect";
import type { MachineSessionFoldersPort } from "../ports/session-folders-port";
import { unexpectedEffectCall } from "./service-test-doubles";

/** The session folders of a test runner. A method that the test does not give fails each call. */
export const createSessionFoldersTestDouble = (
  overrides: Partial<MachineSessionFoldersPort> = {},
): MachineSessionFoldersPort => ({
  dataFolder: unexpectedEffectCall("session folders", "dataFolder"),
  root: unexpectedEffectCall("session folders", "root"),
  plan: unexpectedEffectCall("session folders", "plan"),
  create: unexpectedEffectCall("session folders", "create"),
  recreate: unexpectedEffectCall("session folders", "recreate"),
  discardEmpty: unexpectedEffectCall("session folders", "discardEmpty"),
  remove: unexpectedEffectCall("session folders", "remove"),
  requireFolder: unexpectedEffectCall("session folders", "requireFolder"),
  listEntries: unexpectedEffectCall("session folders", "listEntries"),
  listFolders: unexpectedEffectCall("session folders", "listFolders"),
  // The repositories of the tests are not in the session folders.
  findInside: () => Effect.succeed([]),
  ...overrides,
});
