import { expect, test } from "bun:test";
import { createReconnectDelay } from "./reconnect-delay";

test("mobile keeps a short retry window while a VPN returns, then backs off during an outage", () => {
  const delay = createReconnectDelay("mobile");
  delay.connected();
  expect(delay.next()).toBeLessThanOrEqual(250);
  expect(delay.next()).toBeLessThanOrEqual(1_000);
  for (let attempt = 0; attempt < 5; attempt++) {
    const interval = delay.next();
    expect(interval).toBeGreaterThanOrEqual(1_500);
    expect(interval).toBeLessThanOrEqual(2_000);
  }
  expect(delay.next()).toBeGreaterThanOrEqual(3_000);
  expect(delay.next()).toBeGreaterThanOrEqual(6_000);
  expect(delay.next()).toBeGreaterThanOrEqual(11_250);
  delay.reset();
  expect(delay.next()).toBe(500);
});
