type Point = { x: number; y: number };
type Scroll = Point & { type: "scroll"; deltaX: number; deltaY: number };

// Use screen CSS pixels per millisecond. A wider remote viewport must not
// change the speed of a swipe on the device.
const DECELERATION = 0.0035;

export function createBrowserScroll(post: (event: Scroll) => void) {
  let lastTime = 0;
  let vx = 0;
  let vy = 0;
  let frame: number | null = null;

  function stop() {
    const active = frame !== null;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    vx = vy = 0;
    return active;
  }

  return {
    stop,
    begin(time: number) {
      lastTime = time;
      return stop();
    },
    move(point: Point, dx: number, dy: number, scale: number, time: number) {
      const dt = time - lastTime;
      if (dt > 0) {
        const weight = Math.min(1, dt / 40);
        vx += (dx / dt - vx) * weight;
        vy += (dy / dt - vy) * weight;
      }
      lastTime = time;
      post({ type: "scroll", ...point, deltaX: dx * scale, deltaY: dy * scale });
    },
    release(point: Point, scale: number, time: number) {
      const speed = Math.hypot(vx, vy);
      if (speed < 0.15 || time - lastTime > 60) return;
      const duration = Math.min(speed / DECELERATION, 900);
      const x = (vx / speed) * scale;
      const y = (vy / speed) * scale;
      let previous = 0;
      const tick = (now: number) => {
        const elapsed = Math.min(duration, Math.max(0, now - time));
        const distance = DECELERATION * elapsed * (duration - elapsed / 2);
        const delta = distance - previous;
        previous = distance;
        if (delta > 0) post({ type: "scroll", ...point, deltaX: x * delta, deltaY: y * delta });
        frame = elapsed < duration ? requestAnimationFrame(tick) : null;
      };
      frame = requestAnimationFrame(tick);
    },
  };
}
