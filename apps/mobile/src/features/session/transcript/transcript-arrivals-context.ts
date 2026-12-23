import { createContext } from "react";
import { NO_ARRIVALS, type TranscriptArrivals } from "./transcript-arrivals";

/** The rows that came live in this transcript. A row reads them once, when it mounts. */
export const TranscriptArrivalsContext = createContext<TranscriptArrivals>(NO_ARRIVALS);
