import { describe, expect, it } from "vitest";
import {
  clampBox,
  clampCorners,
  computeHomography,
  defaultCorners,
  defaultRedactionBoxes,
  isConvexQuad,
  mapPoint,
  normalizeBox,
  quadOutputSize,
  rotatePointInCanvas,
  rotatedCanvasSize,
  type Point,
} from "@/lib/geometry";

function expectPointClose(actual: Point, expected: Point, precision = 5) {
  expect(actual.x).toBeCloseTo(expected.x, precision);
  expect(actual.y).toBeCloseTo(expected.y, precision);
}

describe("geometry primitives", () => {
  it("normalizes boxes drawn in any drag direction", () => {
    expect(normalizeBox({ x: 90, y: 40 }, { x: 10, y: 5 })).toEqual({ x: 10, y: 5, w: 80, h: 35 });
    expect(normalizeBox({ x: 10, y: 5 }, { x: 90, y: 40 })).toEqual({ x: 10, y: 5, w: 80, h: 35 });
  });

  it("clamps boxes into the canvas with a minimum 1px extent", () => {
    expect(clampBox({ x: -50, y: -10, w: 100, h: 60 }, 400, 300)).toEqual({ x: 0, y: 0, w: 50, h: 50 });
    expect(clampBox({ x: 500, y: 400, w: 30, h: 30 }, 400, 300)).toEqual({ x: 400, y: 300, w: 1, h: 1 });
    expect(clampBox({ x: 100, y: 100, w: -40, h: -20 }, 400, 300)).toEqual({ x: 60, y: 80, w: 40, h: 20 });
  });

  it("pre-highlights the top header strip and a narrow footer strip", () => {
    const boxes = defaultRedactionBoxes(1600, 1000);
    expect(boxes).toHaveLength(2);
    expect(boxes[0]).toEqual({ x: 0, y: 0, w: 1600, h: 140 });
    expect(boxes[1]).toEqual({ x: 0, y: 965, w: 1600, h: 35 });
  });

  it("always includes a header strip even for tiny images", () => {
    const boxes = defaultRedactionBoxes(100, 120);
    expect(boxes[0]).toEqual({ x: 0, y: 0, w: 100, h: 24 });
    expect(boxes[0].h).toBeLessThanOrEqual(120);
    expect(boxes).toHaveLength(1);
  });

  it("clamps moved corners to the canvas bounds", () => {
    const clamped = clampCorners(
      [
        { x: -10, y: -5 },
        { x: 900, y: 20 },
        { x: 150, y: 250 },
        { x: 5, y: 400 },
      ],
      200,
      300,
    );
    expect(clamped).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 20 },
      { x: 150, y: 250 },
      { x: 5, y: 300 },
    ]);
    expect(defaultCorners(200, 300)).toEqual([
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 300 },
      { x: 0, y: 300 },
    ]);
  });
});

describe("homography", () => {
  const rect: Point[] = [
    { x: 0, y: 0 },
    { x: 800, y: 0 },
    { x: 800, y: 600 },
    { x: 0, y: 600 },
  ];
  const quad: Point[] = [
    { x: 45, y: 30 },
    { x: 760, y: 52 },
    { x: 790, y: 580 },
    { x: 28, y: 565 },
  ];

  it("maps the four source corners exactly onto the four destination corners", () => {
    const h = computeHomography(rect, quad);
    for (let i = 0; i < 4; i++) {
      expectPointClose(mapPoint(h, rect[i]), quad[i], 4);
    }
  });

  it("maps a perspective quad back to the destination rectangle (inverse direction)", () => {
    const h = computeHomography(quad, rect);
    for (let i = 0; i < 4; i++) {
      expectPointClose(mapPoint(h, quad[i]), rect[i], 4);
    }
  });

  it("maps the rectangle centre to the quad centre", () => {
    const h = computeHomography(rect, quad);
    const mapped = mapPoint(h, { x: 400, y: 300 });
    expect(mapped.x).toBeGreaterThan(400);
    expect(mapped.x).toBeLessThan(412);
    expect(mapped.y).toBeGreaterThan(290);
    expect(mapped.y).toBeLessThan(315);
  });

  it("rejects degenerate inputs", () => {
    expect(() => computeHomography(rect.slice(0, 3), quad)).toThrow();
    expect(() =>
      computeHomography(
        [
          { x: 0, y: 0 },
          { x: 0, y: 0 },
          { x: 0, y: 0 },
          { x: 0, y: 0 },
        ],
        quad,
      ),
    ).toThrow(/Degenerate/);
  });

  it("estimates output size from average opposing edge lengths", () => {
    const size = quadOutputSize([
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 50 },
      { x: 0, y: 50 },
    ]);
    expect(size).toEqual({ width: 100, height: 50 });

    const skewed = quadOutputSize([
      { x: 0, y: 0 },
      { x: 110, y: 0 },
      { x: 100, y: 70 },
      { x: 0, y: 50 },
    ]);
    expect(skewed).toEqual({ width: 106, height: 60 });
  });
});

describe("convex quad validation", () => {
  it("accepts default, perspective, and clockwise/counter-clockwise convex quads", () => {
    expect(isConvexQuad(defaultCorners(100, 100))).toBe(true);
    expect(
      isConvexQuad([
        { x: 10, y: 10 },
        { x: 90, y: 20 },
        { x: 80, y: 95 },
        { x: 15, y: 85 },
      ]),
    ).toBe(true);
    expect(
      isConvexQuad([
        { x: 0, y: 0 },
        { x: 0, y: 100 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
      ]),
    ).toBe(true);
  });

  it("rejects self-intersecting (bow-tie) and collinear quads", () => {
    expect(
      isConvexQuad([
        { x: 0, y: 0 },
        { x: 100, y: 100 },
        { x: 100, y: 0 },
        { x: 0, y: 100 },
      ]),
    ).toBe(false);
    expect(
      isConvexQuad([
        { x: 0, y: 0 },
        { x: 50, y: 0 },
        { x: 100, y: 0 },
        { x: 100, y: 50 },
      ]),
    ).toBe(false);
    expect(isConvexQuad(defaultCorners(100, 100).slice(0, 3))).toBe(false);
  });
});

describe("rotation math", () => {
  it("computes the expanded canvas size for 90° and arbitrary angles", () => {
    expect(rotatedCanvasSize(200, 100, 90)).toEqual({ width: 100, height: 200 });
    expect(rotatedCanvasSize(200, 100, -90)).toEqual({ width: 100, height: 200 });
    expect(rotatedCanvasSize(200, 100, 0)).toEqual({ width: 200, height: 100 });
    const small = rotatedCanvasSize(200, 100, 3);
    expect(small.width).toBeGreaterThan(200);
    expect(small.height).toBeGreaterThan(100);
  });

  it("maps points with the same centered rotation as the canvas transform", () => {
    expect(rotatePointInCanvas({ x: 0, y: 0 }, 200, 100, 0)).toEqual({ x: 0, y: 0 });
    expectPointClose(rotatePointInCanvas({ x: 0, y: 0 }, 200, 100, 90), { x: 100, y: 0 }, 5);
    expectPointClose(rotatePointInCanvas({ x: 200, y: 100 }, 200, 100, 90), { x: 0, y: 200 }, 5);
    const size = rotatedCanvasSize(200, 100, 7);
    expectPointClose(rotatePointInCanvas({ x: 100, y: 50 }, 200, 100, 7), { x: size.width / 2, y: size.height / 2 }, 5);
  });
});
