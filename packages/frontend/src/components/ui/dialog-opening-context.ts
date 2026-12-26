import { createContext } from "react";

/** True while the body and the footer of a dialog that just opened do not react. */
export const DialogOpeningContext = createContext(false);
