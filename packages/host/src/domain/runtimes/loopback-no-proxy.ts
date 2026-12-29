type Environment = Readonly<Record<string, string | undefined>>;

/**
 * The `NO_PROXY` list of `env` with `entry` added. The HTTP clients of the runtimes send requests
 * for 127.0.0.1 to the proxy of the user, unless this list names it. They differ in the name that
 * they read first, so both names get the entry, and a missing or empty one gets the other list.
 */
export const withNoProxyEntry = (env: Environment, entry: string) => {
  const add = (list: string | undefined) => (list ? `${list},${entry}` : entry);
  return {
    NO_PROXY: add(env.NO_PROXY || env.no_proxy),
    no_proxy: add(env.no_proxy || env.NO_PROXY),
  };
};
