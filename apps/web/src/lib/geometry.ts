export interface Point {
  x: number;
  y: number;
}

export interface RedactionBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  width: number;
  height: number;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampPoint(point: Point, width: number, height: number): Point {
  return {
    x: clamp(point.x, 0, Math.max(0, width)),
    y: clamp(point.y, 0, Math.max(0, height)),
  };
}

export function clampCorners(corners: Point[], width: number, height: number): Point[] {
  return corners.map((point) => clampPoint(point, width, height));
}

export function normalizeBox(a: Point, b: Point): RedactionBox {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export function clampBox(box: RedactionBox, width: number, height: number): RedactionBox {
  const x0 = clamp(Math.min(box.x, box.x + box.w), 0, width);
  const x1 = clamp(Math.max(box.x, box.x + box.w), 0, width);
  const y0 = clamp(Math.min(box.y, box.y + box.h), 0, height);
  const y1 = clamp(Math.max(box.y, box.y + box.h), 0, height);
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

export function defaultCorners(width: number, height: number): Point[] {
  return [
    { x: 0, y: 0 },
    { x: width, y: 0 },
    { x: width, y: height },
    { x: 0, y: height },
  ];
}

/** Pre-highlighted PII zones: the top header strip plus a narrow bottom footer strip. */
export function defaultRedactionBoxes(width: number, height: number): RedactionBox[] {
  const headerHeight = Math.max(24, Math.round(height * 0.14));
  const footerTop = Math.round(height * 0.965);
  const boxes: RedactionBox[] = [{ x: 0, y: 0, w: width, h: headerHeight }];
  if (height - footerTop >= 8) {
    boxes.push({ x: 0, y: footerTop, w: width, h: height - footerTop });
  }
  return boxes;
}

export function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Output rectangle size for a perspective quad (ordered TL, TR, BR, BL). */
export function quadOutputSize(corners: Point[]): Size {
  const [tl, tr, br, bl] = corners;
  const topWidth = distance(tl, tr);
  const bottomWidth = distance(bl, br);
  const leftHeight = distance(tl, bl);
  const rightHeight = distance(tr, br);
  return {
    width: Math.max(1, Math.round((topWidth + bottomWidth) / 2)),
    height: Math.max(1, Math.round((leftHeight + rightHeight) / 2)),
  };
}

function solveLinearSystem(a: number[][], b: number[]): number[] {
  const n = b.length;
  const m = a.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) {
      if (Math.abs(m[row][col]) > Math.abs(m[pivot][col])) pivot = row;
    }
    if (Math.abs(m[pivot][col]) < 1e-12) {
      throw new Error("Degenerate quadrilateral: homography is singular.");
    }
    [m[pivot], m[col]] = [m[col], m[pivot]];
    const divisor = m[col][col];
    for (let j = col; j <= n; j++) m[col][j] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = m[row][col];
      if (factor === 0) continue;
      for (let j = col; j <= n; j++) m[row][j] -= factor * m[col][j];
    }
  }
  return m.map((row) => row[n]);
}

/**
 * 8-DOF projective transform (h0..h7, implicit h8=1) mapping four `from`
 * points onto four `to` points. Useful for dst-rectangle -> source-quad sampling.
 */
export function computeHomography(from: Point[], to: Point[]): number[] {
  if (from.length !== 4 || to.length !== 4) {
    throw new Error("computeHomography requires exactly four point pairs.");
  }
  const a: number[][] = [];
  const b: number[] = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = from[i];
    const { x: X, y: Y } = to[i];
    a.push([x, y, 1, 0, 0, 0, -x * X, -y * X]);
    b.push(X);
    a.push([0, 0, 0, x, y, 1, -x * Y, -y * Y]);
    b.push(Y);
  }
  return solveLinearSystem(a, b);
}

export function mapPoint(h: number[], point: Point): Point {
  const [a, b, c, d, e, f, g, i] = h;
  const denom = g * point.x + i * point.y + 1;
  return {
    x: (a * point.x + b * point.y + c) / denom,
    y: (d * point.x + e * point.y + f) / denom,
  };
}

export function isConvexQuad(corners: Point[]): boolean {
  if (corners.length !== 4) return false;
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const p1 = corners[i];
    const p2 = corners[(i + 1) % 4];
    const p3 = corners[(i + 2) % 4];
    const cross = (p2.x - p1.x) * (p3.y - p2.y) - (p2.y - p1.y) * (p3.x - p2.x);
    if (Math.abs(cross) < 1e-6) return false;
    if (sign === 0) sign = Math.sign(cross);
    else if (Math.sign(cross) !== sign) return false;
  }
  return true;
}

/** Rotated canvas bounding size when rotating a w×h rectangle by degrees. */
export function rotatedCanvasSize(width: number, height: number, degrees: number): Size {
  const rad = (Math.abs(degrees) * Math.PI) / 180;
  return {
    width: Math.max(1, Math.ceil(Math.abs(width * Math.cos(rad)) + Math.abs(height * Math.sin(rad)) - 1e-9)),
    height: Math.max(1, Math.ceil(Math.abs(width * Math.sin(rad)) + Math.abs(height * Math.cos(rad)) - 1e-9)),
  };
}

/** Maps a point from a w×h canvas into the expanded canvas produced by rotating by degrees. */
export function rotatePointInCanvas(point: Point, width: number, height: number, degrees: number): Point {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const target = rotatedCanvasSize(width, height, degrees);
  const dx = point.x - width / 2;
  const dy = point.y - height / 2;
  return {
    x: target.width / 2 + dx * cos - dy * sin,
    y: target.height / 2 + dx * sin + dy * cos,
  };
}
