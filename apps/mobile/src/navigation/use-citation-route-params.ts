import { useLocalSearchParams } from "expo-router";
import { useMemo } from "react";
import {
  type CitationRouteParams,
  type RawCitationRouteParams,
  readCitationRouteParams,
} from "./citation-params";

/**
 * The citation values of the route of a task document or artifact screen. A session that opens
 * the screen passes its chat in `citeTo`, and a sent citation passes its passage in `mark` and the
 * ID of a cited free artifact in `artifactId`. The value stays the same while the params do not
 * change.
 */
export const useCitationRouteParams = (): CitationRouteParams => {
  const { citeTo, mark, artifactId } = useLocalSearchParams<RawCitationRouteParams>();
  return useMemo(
    () => readCitationRouteParams({ citeTo, mark, artifactId }),
    [citeTo, mark, artifactId],
  );
};
