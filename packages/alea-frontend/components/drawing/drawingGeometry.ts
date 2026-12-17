export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type ResizeHandle = 'tl' | 't' | 'tr' | 'r' | 'br' | 'b' | 'bl' | 'l';

export type DrawingTool = 'off' | 'pen' | 'select';

export interface DrawingRecord {
  id: string;
  fragmentUri: string;
  fragmentKind: string;
  fragmentIndex: number;
  capturedFragmentWidth: number;
  box: Box;
  strokes: number[][];
  color: string;
  thickness: number;
  createdAt: number;
  modifiedAt: number;
}

export interface Placement {
  tx: number;
  ty: number;
  sx: number;
  sy: number;
  attr: string;
}

export const MIN_EXTENT = 8;
export const HIT_PAD = 6;
export const SAMPLE_GAP = 2;
export const GROUP_WINDOW_MS = 30000;
export const GROUP_GAP_MIN = 16;
export const GROUP_GAP_PER_THICKNESS = 10;

export function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function flattenPoints(points: Point[]): number[] {
  const out: number[] = [];
  for (const p of points) out.push(round1(p.x), round1(p.y));
  return out;
}

export function pointCount(pts: number[]): number {
  return Math.floor(pts.length / 2);
}

export function pathFromPoints(pts: number[]): string {
  const n = pointCount(pts);
  if (n === 0) return '';
  if (n === 1) return `M ${pts[0]} ${pts[1]} L ${pts[0]} ${pts[1]}`;
  let d = `M ${pts[0]} ${pts[1]}`;
  for (let i = 1; i < n - 1; i++) {
    const x = pts[2 * i];
    const y = pts[2 * i + 1];
    const xn = pts[2 * i + 2];
    const yn = pts[2 * i + 3];
    d += ` Q ${x} ${y}, ${round1((x + xn) / 2)} ${round1((y + yn) / 2)}`;
  }
  d += ` L ${pts[2 * (n - 1)]} ${pts[2 * (n - 1) + 1]}`;
  return d;
}

export function liveExtend(prefix: string, prev: Point, next: Point): string {
  return (
    prefix +
    ` Q ${round1(prev.x)} ${round1(prev.y)}, ${round1((prev.x + next.x) / 2)} ${round1(
      (prev.y + next.y) / 2
    )}`
  );
}

export function liveDraw(prefix: string, last: Point): string {
  return prefix + ` L ${round1(last.x)} ${round1(last.y)}`;
}

export function farEnough(a: Point, b: Point): boolean {
  return Math.hypot(b.x - a.x, b.y - a.y) >= SAMPLE_GAP;
}

function perpendicularDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
) {
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(px - ax, py - ay);
  return Math.abs(dy * px - dx * py + bx * ay - by * ax) / len;
}

export function simplifyPoints(pts: number[], epsilon: number): number[] {
  const n = pointCount(pts);
  if (n < 3) return pts.slice();
  const keep = new Array<boolean>(n).fill(false);
  keep[0] = true;
  keep[n - 1] = true;
  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length) {
    const [first, last] = stack.pop() as [number, number];
    let maxDist = 0;
    let index = -1;
    for (let i = first + 1; i < last; i++) {
      const d = perpendicularDistance(
        pts[2 * i],
        pts[2 * i + 1],
        pts[2 * first],
        pts[2 * first + 1],
        pts[2 * last],
        pts[2 * last + 1]
      );
      if (d > maxDist) {
        maxDist = d;
        index = i;
      }
    }
    if (index !== -1 && maxDist > epsilon) {
      keep[index] = true;
      stack.push([first, index], [index, last]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) out.push(pts[2 * i], pts[2 * i + 1]);
  }
  return out;
}

export function naturalBox(strokes: number[][], thickness: number): Box {
  let seen = false;
  let minX = 0;
  let maxX = 0;
  let minY = 0;
  let maxY = 0;
  for (const pts of strokes) {
    const n = pointCount(pts);
    for (let i = 0; i < n; i++) {
      const x = pts[2 * i];
      const y = pts[2 * i + 1];
      if (!seen) {
        minX = x;
        maxX = x;
        minY = y;
        maxY = y;
        seen = true;
        continue;
      }
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (!seen) return { x: 0, y: 0, w: thickness, h: thickness };
  const wRaw = maxX - minX;
  const hRaw = maxY - minY;
  const w = Math.max(wRaw, thickness);
  const h = Math.max(hRaw, thickness);
  return { x: minX - (w - wRaw) / 2, y: minY - (h - hRaw) / 2, w, h };
}

export function transformFor(origin: Point, box: Box, nat: Box): Placement {
  const sx = nat.w === 0 ? 1 : box.w / nat.w;
  const sy = nat.h === 0 ? 1 : box.h / nat.h;
  const tx = origin.x + box.x - sx * nat.x;
  const ty = origin.y + box.y - sy * nat.y;
  return {
    tx,
    ty,
    sx,
    sy,
    attr: `translate(${tx.toFixed(2)} ${ty.toFixed(2)}) scale(${sx.toFixed(4)} ${sy.toFixed(4)})`,
  };
}

export function pathFromStrokes(strokes: number[][]): string {
  const parts: string[] = [];
  for (const pts of strokes) {
    const d = pathFromPoints(pts);
    if (d) parts.push(d);
  }
  return parts.join(' ');
}

export function boxFromPlacement(origin: Point, placement: Placement, nat: Box): Box {
  return {
    x: placement.tx - origin.x + placement.sx * nat.x,
    y: placement.ty - origin.y + placement.sy * nat.y,
    w: placement.sx * nat.w,
    h: placement.sy * nat.h,
  };
}

export function contentToNatural(placement: Placement, point: Point): Point {
  return {
    x: placement.sx === 0 ? 0 : (point.x - placement.tx) / placement.sx,
    y: placement.sy === 0 ? 0 : (point.y - placement.ty) / placement.sy,
  };
}

export function boxGap(a: Box, b: Box): number {
  const dx = Math.max(0, Math.max(a.x - (b.x + b.w), b.x - (a.x + a.w)));
  const dy = Math.max(0, Math.max(a.y - (b.y + b.h), b.y - (a.y + a.h)));
  return Math.sqrt(dx * dx + dy * dy);
}

export function groupGapFor(thickness: number): number {
  return Math.max(GROUP_GAP_MIN, thickness * GROUP_GAP_PER_THICKNESS);
}

export function visualBox(origin: Point, box: Box, thickness: number, sx: number, sy: number): Box {
  const px = (thickness * sx) / 2;
  const py = (thickness * sy) / 2;
  return {
    x: origin.x + box.x - px,
    y: origin.y + box.y - py,
    w: box.w + 2 * px,
    h: box.h + 2 * py,
  };
}

export function hitStrokeWidth(thickness: number, sx: number, sy: number): number {
  return thickness + (2 * HIT_PAD) / Math.max(sx, sy, 0.01);
}

export function contentToLocal(cx: number, cy: number, p: Placement): Point {
  return { x: (cx - p.tx) / p.sx, y: (cy - p.ty) / p.sy };
}

export function resizeBox(start: Box, handle: ResizeHandle, dx: number, dy: number): Box {
  let { x, y, w, h } = start;
  if (handle.includes('r')) {
    w = Math.max(start.w + dx, MIN_EXTENT);
  } else if (handle.includes('l')) {
    w = Math.max(start.w - dx, MIN_EXTENT);
    x = start.x + (start.w - w);
  }
  if (handle.includes('b')) {
    h = Math.max(start.h + dy, MIN_EXTENT);
  } else if (handle.includes('t')) {
    h = Math.max(start.h - dy, MIN_EXTENT);
    y = start.y + (start.h - h);
  }
  return { x, y, w, h };
}

export function boxContains(b: Box, x: number, y: number, pad: number): boolean {
  return x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
}
