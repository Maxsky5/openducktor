import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import {
  type CitationRouteParams,
  type RawCitationRouteParams,
  readCitationRouteParams,
} from "./citation-params";

/**
 * The citation values of the route of a task document or artifact screen. A session that opens
 * the screen passes its chat in `citeTo`, and a sent citation passes its passage in `mark`. The
 * value stays the same while the params do not change.
 */
export const useCitationRouteParams = (): CitationRouteParams => {
  const { citeTo, mark } = useLocalSearchParams<RawCitationRouteParams>();
  return useMemo(() => readCitationRouteParams({ citeTo, mark }), [citeTo, mark]);
};
