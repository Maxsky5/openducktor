import { hostname } from "node:os";

/**
 * The name of this computer, without its network domain such as `.home` or `.local`. Some networks
 * give a computer no name of its own, so the result is then `unnamed`.
 */
export const computerName = (unnamed: string, host = hostname()): string => {
  const [name = ""] = host.split(".");
  const hasName = /\p{L}/u.test(name) && name.toLowerCase() !== "localhost";
  return hasName ? name.slice(0, 128) : unnamed;
};
