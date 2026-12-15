import { z } from "zod";

const rectangle = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  width: z.number().positive().finite(),
  height: z.number().positive().finite(),
});

const directions = ["top", "right", "bottom", "left"] as const;

export function ComposerSpaceHint() {
  return (
    <div className="composer-space-hint" role="status">
      <span>Minimize chat to keep editing.</span>
    </div>
  );
}

export function positionDialogClearOfComposer(rectangles: unknown) {
  const root = document.documentElement;
  const width = root.clientWidth;
  const height = root.clientHeight;
  const reported = rectangle.array().safeParse(rectangles).data ?? [];
  // Work can report pane pixels while its iframe uses a doubled CSS viewport.
  // In a split pane, the reported chat can extend beyond its right edge while
  // staying anchored near its physical bottom. Reserve both interpretations.
  const halfWidth = width / 2;
  const halfHeight = height / 2;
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
  const fitsHalfViewport = reported.every(({ x, y, width: w, height: h }) => {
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
    (expandedComposer || clippedComposer) && fitsHalfViewport
      ? [
          ...reported,
          ...reported.map(({ x, y, width, height }) => ({
            x: x * 2,
            y: y * 2,
            width: width * 2,
            height: height * 2,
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
  // When the host leaves no room for the editor, keep its recovery hint
  // in a clear edge strip without moving or resetting the active form.
  const hint = area
    ? undefined
    : candidates
        .filter(
          ({ width, height }) =>
            (width >= 260 && height >= 44) || (width >= 132 && height >= 96),
        )
        .sort((a, b) => b.width - a.width)[0];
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
