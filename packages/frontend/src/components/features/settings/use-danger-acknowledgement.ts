import { useState } from "react";

/**
 * The safety acknowledgement of a risky draft. The key names the new risky choices, and an empty
 * key needs no acknowledgement. A changed key asks again.
 */
export const useDangerAcknowledgement = (key: string) => {
  const [acknowledgedKey, setAcknowledgedKey] = useState("");
  if (acknowledgedKey && acknowledgedKey !== key) setAcknowledgedKey("");
  const required = key !== "";
  return {
    required,
    acknowledged: required && acknowledgedKey === key,
    setAcknowledged: (acknowledged: boolean): void => setAcknowledgedKey(acknowledged ? key : ""),
  };
};
