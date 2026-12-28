import { expect, test } from "bun:test";
import {
  codexSessionRuntimeRef,
  codexTurnFixture,
  createAdapterWithTransport,
  createHistoryTransport,
} from "./codex-app-server-adapter.test-harness";

for (const [turnStatus, expected] of [
  ["interrupted", { status: "interrupted" }],
  ["failed", { status: "incomplete", incompleteReason: "runtime_failure" }],
  ["completed", { status: "incomplete", incompleteReason: "incomplete_history" }],
  ["inProgress", { status: "incomplete", incompleteReason: "unknown_status" }],
] as const) {
  test(`history preserves the ${turnStatus} turn outcome for an unknown image status`, async () => {
    const ref = { ...codexSessionRuntimeRef(), externalSessionId: "unknown-image-status" };
    const adapter = createAdapterWithTransport(
      createHistoryTransport(
        {
          id: ref.externalSessionId,
          cwd: ref.workingDirectory,
          status: { type: "active", activeFlags: [] },
        },
        async () => [
          codexTurnFixture({
            id: "turn",
            status: turnStatus,
            items: [
              {
                type: "imageGeneration",
                id: "image",
                status: "future_status",
                result: "",
                revisedPrompt: null,
                transparentBackground: null,
                failure: null,
              },
            ],
          }),
        ],
      ),
    );
    try {
      const history = await adapter.loadSessionHistory(ref);
      const images = history
        .flatMap((message) => message.parts)
        .filter((part) => part.kind === "image_generation");
      expect(images).toHaveLength(1);
      expect(images[0]).toMatchObject(expected);
    } finally {
      adapter.releaseRuntime("runtime-live");
    }
  });
}
