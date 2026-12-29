import { z } from "zod";

const rectangle = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().finite(),
  height: z.number().positive().finite(),
});

const directions = ["top", "right", "bottom", "left"] as const;

export function ComposerSpaceHint({ message }: { message?: string } = {}) {
  return (
    <div className="composer-space-hint" role="status" aria-live="polite">
      <span>{message ?? "Minimize chat to keep editing."}</span>
    </div>
  );
}

export function positionDialogClearOfComposer(rectangles: unknown) {
  const root = document.documentElement;
  const width = root.clientWidth;
  const height = root.clientHeight;
  const reported = rectangle.array().safeParse(rectangles).data ?? [];
  const dpr = window.devicePixelRatio > 1 ? window.devicePixelRatio : 2;
  const halfWidth = width / dpr;
  const halfHeight = height / dpr;
  const expandedComposer = reported.some((rect) => rect.height >= height / 3);
  const clippedComposer = reported.some(({ x, y, width: w, height: h }) => {
    const bottomInset = halfHeight - y - h;
    return (
      x < halfWidth &&
      x + w > halfWidth &&
      bottomInset >= 0 &&
      bottomInset <= 24
    );
  });
  const fitsScaledViewport =
    dpr > 1 &&
    reported.every(({ x, y, width: w, height: h }) => {
      const right = x + w;
      const bottom = y + h;
      return (
        right > 0 &&
        (right <= halfWidth || (clippedComposer && x < halfWidth)) &&
        bottom > 0 &&
        bottom <= halfHeight
      );
    });
  const bounds =
    (expandedComposer || clippedComposer) && fitsScaledViewport
      ? [
          ...reported,
          ...reported.map(({ x, y, width: w, height: h }) => ({
            x: x * dpr,
            y: y * dpr,
            width: w * dpr,
            height: h * dpr,
          })),
        ]
      : reported;
  const occupied = bounds
    .map(({ x, y, width: w, height: h }) => ({
      left: Math.max(0, x),
      right: Math.min(width, x + w),
      top: Math.max(0, y),
      bottom: Math.min(height, y + h),
    }))
    .filter(({ left, right, top, bottom }) => left < right && top < bottom);

  // Build candidate edge strips avoiding individual occupied rects (not just their union).
  const candidateStrips = (
    rects: typeof occupied,
  ): Array<{ x: number; y: number; width: number; height: number }> => {
    if (!rects.length) return [];
    const topLimit = Math.min(...rects.map((r) => r.top));
    const bottomStart = Math.max(...rects.map((r) => r.bottom));
    const leftLimit = Math.min(...rects.map((r) => r.left));
    const rightStart = Math.max(...rects.map((r) => r.right));
    const strips = [
      { width, height: topLimit, x: 0, y: 0 },
      { width, height: height - bottomStart, x: 0, y: bottomStart },
      { width: leftLimit, height, x: 0, y: 0 },
      { width: width - rightStart, height, x: rightStart, y: 0 },
    ];
    // Add corner-avoiding horizontal/vertical halves when multiple rects sit on opposite edges.
    for (const r of rects) {
      for (const candidate of [
        { x: 0, y: 0, width, height: r.top },
        { x: 0, y: r.bottom, width, height: height - r.bottom },
        { x: 0, y: 0, width: r.left, height },
        { x: r.right, y: 0, width: width - r.right, height },
      ]) {
        if (
          candidate.width > 0 &&
          candidate.height > 0 &&
          rects.every(
            (other) =>
              other.right <= candidate.x ||
              other.left >= candidate.x + candidate.width ||
              other.bottom <= candidate.y ||
              other.top >= candidate.y + candidate.height,
          )
        ) {
          strips.push(candidate);
        }
      }
    }
    return strips;
  };

  const candidates = candidateStrips(occupied);
  const area = candidates
    .filter(({ width: w, height: h }) => w >= 300 && h >= 220)
    .sort((a, b) => b.width * b.height - a.width * a.height)[0];
  const hint = area
    ? undefined
    : (candidates
        .filter(
          ({ width: w, height: h }) =>
            (w >= 260 && h >= 44) || (w >= 132 && h >= 96),
        )
        .sort((a, b) => b.width - a.width)[0] ??
      (occupied.length
        ? { x: 0, y: 0, width, height: Math.min(56, height) }
        : undefined));
  root.toggleAttribute("data-composer-dialog-region", Boolean(area));
  root.toggleAttribute("data-composer-space-hint", Boolean(hint));
  const region = area ?? hint;
  if (!region) {
    for (const side of directions)
      root.style.removeProperty("--composer-dialog-" + side);
    return;
  }
  const insets = [
    region.y,
    width - region.x - region.width,
    height - region.y - region.height,
    region.x,
  ];
  directions.forEach((side, index) => {
    root.style.setProperty(
      "--composer-dialog-" + side,
      insets[index] + 8 + "px",
    );
  });
}
