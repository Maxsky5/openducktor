import { useLocalSearchParams } from "expo-router";
import type { ReactElement } from "react";
import { parseSessionCardParams } from "@/features/session/session-card-params";
import { SessionCardSheet } from "@/features/session/session-card-sheet";

export default function SessionCardRoute(): ReactElement {
  return <SessionCardSheet session={parseSessionCardParams(useLocalSearchParams())} />;
}
