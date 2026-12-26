import { describe, expect, it } from "vitest";
import { lensPixels } from "./lens-map";

const at = (map: Uint8ClampedArray, width: number, x: number, y: number) => Array.from(map.slice((y * width + x) * 4, (y * width + x) * 4 + 4));

describe("lensPixels", () => {
  const width = 80;
  const height = 40;
  const map = lensPixels(width, height, 12, 10);

  it("leaves the flat middle undistorted", () => {
    expect(at(map, width, 40, 20)).toEqual([128, 128, 128, 255]);
  });

  it("bends every straight edge towards the inside", () => {
    expect(at(map, width, 0, 20)[0]).toBeGreaterThan(200);
    expect(at(map, width, width - 1, 20)[0]).toBeLessThan(56);
    expect(at(map, width, 40, 0)[1]).toBeGreaterThan(200);
    expect(at(map, width, 40, height - 1)[1]).toBeLessThan(56);
  });

  it("fades out across the bezel instead of stopping abruptly", () => {
    const row = Array.from({ length: 12 }, (_, x) => at(map, width, x, 20)[0]);
    for (let i = 1; i < row.length; i++) expect(row[i]).toBeLessThanOrEqual(row[i - 1]);
    expect(row[11]).toBe(128);
  });

  it("handles a radius larger than the element", () => {
    expect(lensPixels(20, 10, 999, 8)).toHaveLength(20 * 10 * 4);
  });
});
