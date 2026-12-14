import { z } from "zod";

const rectangle = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().finite(),
  height: z.number().positive().finite(),
});

const directions = ["top", "right", "bottom", "left"] as const;

export function positionDialogClearOfComposer(rectangles: unknown) {
  const root = document.documentElement;
  const width = root.clientWidth;
  const height = root.clientHeight;
  const parsed = rectangle.array().safeParse(rectangles);
  const occupied = (parsed.data ?? [])
    .map(({ x, y, width: w, height: h }) => ({
      left: Math.max(0, x),
      right: Math.min(width, x + w),
      top: Math.max(0, y),
      bottom: Math.min(height, y + h),
    }))
    .filter(({ left, right, top, bottom }) => left < right && top < bottom);

  const edge = {
    left: Math.min(...occupied.map((rect) => rect.left)),
    right: Math.max(...occupied.map((rect) => rect.right)),
    top: Math.min(...occupied.map((rect) => rect.top)),
    bottom: Math.max(...occupied.map((rect) => rect.bottom)),
  };
  // Each edge region stays clear of all reported occlusions.
  const candidates = occupied.length
    ? [
        { width, height: edge.top, x: 0, y: 0 },
        { width, height: height - edge.bottom, x: 0, y: edge.bottom },
        { width: edge.left, height, x: 0, y: 0 },
        { width: width - edge.right, height, x: edge.right, y: 0 },
      ]
    : [];
  const area = candidates
    .filter(({ width, height }) => width >= 300 && height >= 220)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  root.toggleAttribute("data-composer-dialog-region", Boolean(area));
  if (!area) {
    for (const side of directions)
      root.style.removeProperty("--composer-dialog-" + side);
    return;
  }
  const insets = [
    area.y,
    width - area.x - area.width,
    height - area.y - area.height,
    area.x,
  ];
  directions.forEach((side, index) => {
    root.style.setProperty(
      "--composer-dialog-" + side,
      insets[index] + 8 + "px",
    );
  });
}
