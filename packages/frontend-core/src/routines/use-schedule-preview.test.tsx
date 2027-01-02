import "../test-support/dom-environment";
import { expect, test } from "bun:test";
import type { RoutineSchedulePreview } from "@openducktor/contracts";
import { act, renderHook, waitFor } from "@testing-library/react";
import { ClientConnectionProvider } from "../connection/client-connection-react";
import { createRoutineFixture } from "../test-support/routine-fixture";
import {
  createTestClientConnection,
  createTestHostConnection,
} from "../test-support/test-client-connection";
import { routineFormValues } from "./routine-form-model";
import { useSchedulePreview } from "./use-schedule-preview";

test("the line keeps the answer to the draft before until the host answers", async () => {
  const pending = new Map<string, (preview: RoutineSchedulePreview) => void>();
  const connection = createTestClientConnection({
    host: createTestHostConnection({
      client: {
        routineSchedulePreview: ({ schedule }) =>
          new Promise((resolve) => pending.set(schedule.kind, resolve)),
      },
    }),
  });
  const routine = createRoutineFixture();
  const { schedule: saved } = routineFormValues(routine);
  const { result, rerender, unmount } = renderHook(
    ({ draft }) => useSchedulePreview(draft, routine).answer,
    {
      initialProps: { draft: saved },
      wrapper: ({ children }) => (
        <ClientConnectionProvider connection={connection}>{children}</ClientConnectionProvider>
      ),
    },
  );
  const savedAnswer = { kind: "daily", preview: { text: "Every day at 08:00" } } as const;
  expect(result.current).toMatchObject(savedAnswer);

  rerender({ draft: { ...saved, kind: "hourly", minute: "5" } });
  expect(result.current).toMatchObject(savedAnswer);

  const hourly = {
    status: "valid",
    text: "Every hour at :05",
    nextRunAt: "2027-01-05T07:05:00.000Z",
  } as const;
  await waitFor(() => expect(pending.has("hourly")).toBe(true));
  await act(async () => pending.get("hourly")!(hourly));
  await waitFor(() => expect(result.current).toEqual({ kind: "hourly", preview: hourly }));

  const withoutDate = { ...saved, kind: "once", date: "" } as const;
  rerender({ draft: withoutDate });
  expect(result.current).toEqual({ kind: "once", preview: null });
  rerender({ draft: saved });
  expect(result.current).toEqual({ kind: "once", preview: null });
  unmount();
  await connection.dispose();
});
