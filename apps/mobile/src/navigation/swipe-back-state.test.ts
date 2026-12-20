import { afterEach, describe, expect, it } from "bun:test";
import {
  ATTACHED_POP_LEAD_MS,
  clearSwipeRevealedRouteKey,
  getSwipeRevealedRouteKey,
  setSwipeRevealedRouteKey,
  subscribeSwipeRevealedRoute,
  swipeDismissDurationMs,
  swipeDismissTriggerX,
} from "./swipe-back-state";

afterEach(() => {
  setSwipeRevealedRouteKey(null);
});

describe("swipeDismissDurationMs", () => {
  it("returns 0 when the screen is already off the right edge", () => {
    expect(swipeDismissDurationMs(1080, 1080, 0)).toBe(0);
    expect(swipeDismissDurationMs(1078.5, 1080, 200)).toBe(0);
  });

  it("scales smoothly with remaining distance and caps at 160ms", () => {
    const nearEdge = swipeDismissDurationMs(950, 1080, 0);
    const midScreen = swipeDismissDurationMs(540, 1080, 0);
    const earlyRelease = swipeDismissDurationMs(100, 1080, 0);

    expect(nearEdge).toBeGreaterThanOrEqual(50);
    expect(nearEdge).toBeLessThan(midScreen);
    expect(midScreen).toBeLessThan(earlyRelease);
    expect(earlyRelease).toBeLessThanOrEqual(160);
  });

  it("shortens duration on a fast flick without dropping below 50ms", () => {
    const slow = swipeDismissDurationMs(400, 1080, 100);
    const fast = swipeDismissDurationMs(400, 1080, 9000);
    expect(fast).toBeLessThan(slow);
    expect(fast).toBeGreaterThanOrEqual(50);
  });
});

describe("swipeDismissTriggerX", () => {
  it("triggers immediately when the glide fits inside the pop lead window", () => {
    expect(swipeDismissTriggerX(800, 1080, ATTACHED_POP_LEAD_MS)).toBe(800);
    expect(swipeDismissTriggerX(800, 1080, 50)).toBe(800);
  });

  it("computes the cubic ease-out position with lead time remaining", () => {
    const trigger = swipeDismissTriggerX(280, 1080, ATTACHED_POP_LEAD_MS * 2);
    // 1 - 0.5^3 = 0.875 of the 800px remaining distance -> 280 + 700 = 980.
    expect(trigger).toBeCloseTo(980, 6);
  });
});

describe("swipe revealed route store", () => {
  it("notifies subscribers only when the revealed route key changes", () => {
    let calls = 0;
    const unsubscribe = subscribeSwipeRevealedRoute(() => {
      calls += 1;
    });

    expect(getSwipeRevealedRouteKey()).toBeNull();
    setSwipeRevealedRouteKey("session-1");
    expect(getSwipeRevealedRouteKey()).toBe("session-1");
    expect(calls).toBe(1);

    setSwipeRevealedRouteKey("session-1");
    expect(calls).toBe(1);

    clearSwipeRevealedRouteKey("other-route");
    expect(getSwipeRevealedRouteKey()).toBe("session-1");
    expect(calls).toBe(1);

    clearSwipeRevealedRouteKey("session-1");
    expect(getSwipeRevealedRouteKey()).toBeNull();
    expect(calls).toBe(2);

    unsubscribe();
    setSwipeRevealedRouteKey("session-2");
    expect(calls).toBe(2);
  });
});
