/**
 * A value that the composition binds after the parts that read it. The parts read it only at a
 * call, after the bind. A read before the bind is a composition bug, so it throws `notReady`.
 */
export const lateBound = <Value>(notReady: string) => {
  let bound: { value: Value } | null = null;
  return {
    bind: (value: Value): Value => {
      bound = { value };
      return value;
    },
    get: (): Value => {
      if (bound === null) throw new Error(notReady);
      return bound.value;
    },
  };
};
