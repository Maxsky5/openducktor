/*
 * We adapted the shared outline and parts of the desktop and mobile step
 * track geometry from the AICSS Reasoning Effort component.
 * https://github.com/kvnkld/aicss/tree/main/packages/react/src/reasoning-effort
 *
 * MIT License
 *
 * Copyright (c) 2026 AICSS
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */

type Dimensions = Readonly<{
  radius: number;
  bumpHeight: number;
  shoulderWidth: number;
  capReach: number;
}>;

type Point = { x: number; y: number };

const PHI_MAX = 0.6;

// The native slider calls this geometry from UI-thread worklets.
const smoothstep = (t: number): number => {
  "worklet";
  const x = Math.min(1, Math.max(0, t));
  return x * x * (3 - 2 * x);
};

const capFoot = (
  side: -1 | 1,
  phi: number,
  track: number,
  { radius, bumpHeight }: Dimensions,
): Point => {
  "worklet";
  const crown = side === -1 ? radius : track - radius;
  return {
    x: crown + side * radius * Math.sin(phi),
    y: bumpHeight + radius * (1 - Math.cos(phi)),
  };
};

type ShellGeometry = {
  topL: number;
  topR: number;
  phiL: number;
  phiR: number;
  insetL: number;
  insetR: number;
};

/**
 * The flat top of the label over a track x. Near an end, the outer shoulder walks down the end
 * cap, and the top moves inward so the label stays over the track.
 */
const shellGeometry = (
  cx: number,
  plateau: number,
  track: number,
  dimensions: Dimensions,
): ShellGeometry => {
  "worklet";
  const { radius, shoulderWidth, capReach } = dimensions;
  const crownL = radius;
  const crownR = track - radius;
  let topL = cx - plateau / 2;
  let topR = topL + plateau;
  let phiL = 0;
  let phiR = 0;

  const overflowL = crownL - (topL - shoulderWidth);
  if (overflowL > 0) {
    phiL = PHI_MAX * smoothstep(overflowL / capReach);
    const foot = capFoot(-1, phiL, track, dimensions);
    const minTopL = foot.x + shoulderWidth * Math.cos(phiL);
    if (topL < minTopL) {
      topR += minTopL - topL;
      topL = minTopL;
    }
  }

  const overflowR = topR + shoulderWidth - crownR;
  if (overflowR > 0) {
    phiR = PHI_MAX * smoothstep(overflowR / capReach);
    const foot = capFoot(1, phiR, track, dimensions);
    const maxTopR = foot.x - shoulderWidth * Math.cos(phiR);
    if (topR > maxTopR) {
      topL -= topR - maxTopR;
      topR = maxTopR;
    }
  }

  // A tilted shoulder is shorter in x, which would pull the label onto the outer edge. The top
  // grows inward by that loss, and the label moves with it.
  const insetL = phiL > 0 ? shoulderWidth * (1 - Math.cos(phiL)) : 0;
  const insetR = phiR > 0 ? shoulderWidth * (1 - Math.cos(phiR)) : 0;
  topR += insetL;
  topL -= insetR;
  return { topL, topR, phiL, phiR, insetL, insetR };
};

/** The center x of the label over a track x. */
export const labelCenter = (
  cx: number,
  plateau: number,
  track: number,
  dimensions: Dimensions,
): number => {
  "worklet";
  const shell = shellGeometry(cx, plateau, track, dimensions);
  return (shell.topL + shell.topR) / 2 + (shell.insetL - shell.insetR) / 2;
};

const format = (point: Point): string => {
  "worklet";
  return `${point.x.toFixed(2)} ${point.y.toFixed(2)}`;
};

/** One label shoulder. `phi` tilts the foot onto the cap tangent; 0 is the flat scoop. */
const shoulder = (
  footX: number,
  footY: number,
  topX: number,
  topY: number,
  phi: number,
  dir: 1 | -1,
  shoulderWidth: number,
): string => {
  "worklet";
  const xScale = Math.abs(topX - footX) / shoulderWidth;
  const yScale = Math.max(0.001, (footY - topY) / 20);
  const map = (lx: number, ly: number): Point => ({
    x: footX + dir * lx * xScale,
    y: footY + (ly - 20) * yScale,
  });
  const handle = 5.398 * xScale;
  const p0 = { x: footX, y: footY };
  const c1 = { x: footX + dir * Math.cos(phi) * handle, y: footY - Math.sin(phi) * handle };
  const c2 = map(10.012, 16.114);
  const p1 = map(10.93, 10.794);
  const c3 = map(11.916, 4.577);
  const c4 = map(17.277, 0);
  const p3 = { x: topX, y: topY };
  if (dir === 1)
    return `C${format(c1)} ${format(c2)} ${format(p1)}C${format(c3)} ${format(c4)} ${format(p3)}`;
  return `C${format(c4)} ${format(c3)} ${format(p1)}C${format(c2)} ${format(c1)} ${format(p0)}`;
};

/**
 * The outline of the track. While `open` grows from 0 to 1, the label shoulder grows out of the
 * top edge over the x `cx`.
 */
export const shellPath = (
  cx: number,
  open: number,
  plateau: number,
  track: number,
  dimensions: Dimensions,
): string => {
  "worklet";
  const { bumpHeight: top, radius: r, shoulderWidth } = dimensions;
  const bottom = top + r * 2;
  const crownL = r;
  const crownR = track - r;
  if (open < 0.012) {
    return `M${crownL} ${top}H${crownR}A${r} ${r} 0 0 1 ${crownR} ${bottom}H${crownL}A${r} ${r} 0 0 1 ${crownL} ${top}Z`;
  }
  const bumpTop = top * (1 - open);
  const { topL, topR, phiL, phiR } = shellGeometry(cx, plateau, track, dimensions);
  let path = `M${crownL} ${bottom}`;
  if (phiL > 0.001) {
    const foot = capFoot(-1, phiL, track, dimensions);
    path += `A${r} ${r} 0 0 1 ${format(foot)}`;
    path += shoulder(foot.x, foot.y, topL, bumpTop, phiL, 1, shoulderWidth);
  } else {
    path += `A${r} ${r} 0 0 1 ${crownL} ${top}`;
    const footL = topL - shoulderWidth;
    if (footL > crownL + 0.4) path += `H${footL.toFixed(2)}`;
    path += shoulder(footL, top, topL, bumpTop, 0, 1, shoulderWidth);
  }
  if (topR > topL + 0.4) path += `H${topR.toFixed(2)}`;
  if (phiR > 0.001) {
    const foot = capFoot(1, phiR, track, dimensions);
    path += shoulder(foot.x, foot.y, topR, bumpTop, phiR, -1, shoulderWidth);
  } else {
    const footR = topR + shoulderWidth;
    path += shoulder(footR, top, topR, bumpTop, 0, -1, shoulderWidth);
    if (footR < crownR - 0.4) path += `H${crownR}`;
  }
  return `${path}A${r} ${r} 0 0 1 ${crownR} ${bottom}H${crownL}Z`;
};
