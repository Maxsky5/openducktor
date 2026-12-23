import { useState } from "react";

/**
 * True from the first time that `open` is true. A closed sheet then mounts with its first opening,
 * and stays mounted for its closing motion.
 */
export const useOpenedOnce = (open: boolean): boolean => {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened || open;
};
