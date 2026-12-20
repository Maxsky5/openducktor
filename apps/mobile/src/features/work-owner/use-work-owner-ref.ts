import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import { readWorkOwnerRef, type WorkOwnerRef } from "./work-owner-params";

/** The work owner that the route params of this screen name, or null for an invalid link. */
export const useWorkOwnerRef = (): WorkOwnerRef | null => {
  const { workspaceId, taskId, runnerId, externalSessionId, runtimeKind, workingDirectory } =
    useLocalSearchParams();
  // A chat owner needs every field of its session identity, the runner too.
  return useMemo(
    () =>
      readWorkOwnerRef({
        workspaceId,
        taskId,
        runnerId,
        externalSessionId,
        runtimeKind,
        workingDirectory,
      }),
    [externalSessionId, runnerId, runtimeKind, taskId, workingDirectory, workspaceId],
  );
};
