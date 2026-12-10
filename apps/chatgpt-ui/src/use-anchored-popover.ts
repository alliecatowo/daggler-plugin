import { useLayoutEffect, type RefObject } from "react";
import "./anchored-popover.css";

export function useAnchoredPopover(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
  gap = 6,
) {
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!open || !anchor || !panel) return;
    panel.showPopover?.();
    const edge = 12;
    const align = () => {
      const rect = anchor.getBoundingClientRect();
      const available = window.innerHeight - rect.bottom - gap - edge;
      panel.style.left = `${Math.max(
        edge,
        Math.min(
          rect.left,
          document.documentElement.clientWidth - panel.offsetWidth - edge,
        ),
      )}px`;
      panel.style.top = `${rect.bottom + gap}px`;
      panel.style.setProperty(
        "--anchored-available-height",
        `${Math.max(0, available)}px`,
      );
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(anchor);
    observer.observe(panel);
    window.addEventListener("resize", align);
    window.addEventListener("scroll", align, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", align);
      window.removeEventListener("scroll", align, true);
      panel.hidePopover?.();
    };
  }, [open, anchorRef, panelRef, gap]);
}
