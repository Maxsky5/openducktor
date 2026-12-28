import { cloneProtocolSchema } from "@openducktor/contracts";
import { useLocalSearchParams } from "expo-router";
import type { ReactElement } from "react";
import { LinkRunnerSheet } from "@/features/runners/link-runner-sheet";
import { routeParam } from "@/navigation/route-params";

export default function LinkRunnerRoute(): ReactElement {
  const { workspaceId, protocol } = useLocalSearchParams();
  return (
    <LinkRunnerSheet
      workspaceId={routeParam(workspaceId)}
      initialProtocol={cloneProtocolSchema.safeParse(protocol).data}
    />
  );
}
