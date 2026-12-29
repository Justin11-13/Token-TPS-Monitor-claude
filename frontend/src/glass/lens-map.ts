/**
 * Displacement for a convex glass slab with rounded corners. Each pixel stores where the backdrop should be
 * sampled from: red = x, green = y, 128 = straight through. The bezel bends light inwards, the middle is flat.
 */
export function lensPixels(width: number, height: number, radius: number, bezel: number): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  const halfW = width / 2;
  const halfH = height / 2;
  const r = Math.min(radius, halfW, halfH);
  // Beyond both the corner and bezel, straight edges repeat the same pixels.
  // Copy packed RGBA directly, preserving the byte order of the computed sample.
  const pixels = new Uint32Array(data.buffer);
  const edge = Math.ceil(Math.max(r, bezel));
  for (let y = 0; y < height; y++) {
    if (y > edge && y < height - edge) {
      pixels.copyWithin(y * width, edge * width, (edge + 1) * width);
      continue;
    }
    for (let x = 0; x < width; x++) {
      const px = x + 0.5 - halfW;
      const py = y + 0.5 - halfH;
      const qx = Math.abs(px) - (halfW - r);
      const qy = Math.abs(py) - (halfH - r);
      const corner = Math.hypot(Math.max(qx, 0), Math.max(qy, 0));
      const depth = r - corner - Math.min(Math.max(qx, qy), 0);
      let nx = 0;
      let ny = 0;
      if (qx > 0 && qy > 0 && corner > 0) {
        nx = (Math.sign(px) * qx) / corner;
        ny = (Math.sign(py) * qy) / corner;
      } else if (qx > qy) nx = Math.sign(px);
      else ny = Math.sign(py);
      const t = Math.min(1, Math.max(0, depth / bezel));
      const bend = 1 - Math.sqrt(1 - (1 - t) ** 2);
      const i = (y * width + x) * 4;
      data[i] = 128 - nx * bend * 127;
      data[i + 1] = 128 - ny * bend * 127;
      data[i + 2] = 128;
      data[i + 3] = 255;
      if (x === edge && width > 2 * edge + 1) {
        const start = y * width + x;
        pixels.fill(pixels[start], start + 1, (y + 1) * width - edge);
        x = width - edge - 1;
      }
    }
  }
  return data;
}
