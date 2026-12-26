import { useMemo, type ReactNode } from "react";
import { useXAxisScale, useYAxisScale } from "recharts";

type Position = { x: number; y: number };
const HOVER_RADIUS = 28;

/** Clip the generous hover area at each neighbour's midpoint so dense points stay selectable. */
function hoverPath(cx: number, cy: number, neighbours: Position[]): string {
  let area = Array.from({ length: 16 }, (_, i) => {
    const angle = (i * Math.PI * 2) / 16;
    return { x: Math.cos(angle) * HOVER_RADIUS, y: Math.sin(angle) * HOVER_RADIUS };
  });
  for (const neighbour of neighbours) {
    const dx = neighbour.x - cx;
    const dy = neighbour.y - cy;
    const distance = dx * dx + dy * dy;
    if (distance === 0 || !Number.isFinite(distance)) continue;
    const side = (p: Position) => p.x * dx + p.y * dy - distance / 2;
    const clipped: Position[] = [];
    for (let i = 0; i < area.length; i++) {
      const start = area[i];
      const end = area[(i + 1) % area.length];
      const from = side(start);
      const to = side(end);
      if (from <= 0) clipped.push(start);
      if ((from <= 0) !== (to <= 0)) {
        const t = from / (from - to);
        clipped.push({ x: start.x + t * (end.x - start.x), y: start.y + t * (end.y - start.y) });
      }
    }
    area = clipped;
  }
  return area.map((p, i) => `${i ? "L" : "M"}${p.x + cx},${p.y + cy}`).join(" ") + " Z";
}

export function PointHoverTarget({ cx, cy, points, color, children }: {
  cx?: number; cy?: number; points: Position[]; color: string; children: ReactNode;
}) {
  const xScale = useXAxisScale();
  const yScale = useYAxisScale();
  const path = useMemo(() => {
    if (cx === undefined || cy === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
    const neighbours: Position[] = [];
    for (const point of points) {
      const x = xScale?.(point.x);
      const y = yScale?.(point.y);
      if (typeof x === "number" && typeof y === "number") neighbours.push({ x, y });
    }
    return hoverPath(cx, cy, neighbours);
  }, [cx, cy, points, xScale, yScale]);
  if (!path) return null;
  return (
    <g className="group/model-point">
      <path d={path} fill="transparent" pointerEvents="all" className="model-point-target" />
      <circle cx={cx} cy={cy} r={12} fill={color} fillOpacity={0.18} pointerEvents="none" className="opacity-0 group-hover/model-point:opacity-100" />
      <g pointerEvents="none">{children}</g>
    </g>
  );
}
