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
    let rafId: number | undefined;

    const align = () => {
      const rect = anchor.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom - gap - edge;
      const above = rect.top - gap - edge;
      const panelHeight = panel.offsetHeight;
      const flipAbove =
        below < 180 &&
        above > below &&
        (panelHeight === 0 || below < panelHeight);

      panel.style.left = `${Math.max(
        edge,
        Math.min(
          rect.left,
          document.documentElement.clientWidth - panel.offsetWidth - edge,
        ),
      )}px`;
      if (flipAbove) {
        const available = Math.max(0, above);
        panel.style.top = `${Math.max(edge, rect.top - gap - Math.min(panelHeight, available))}px`;
        panel.style.setProperty(
          "--anchored-available-height",
          `${available}px`,
        );
      } else {
        panel.style.top = `${Math.max(edge, rect.bottom + gap)}px`;
        panel.style.setProperty(
          "--anchored-available-height",
          `${Math.max(0, below)}px`,
        );
      }
    };

    const scheduleAlign = () => {
      if (rafId !== undefined) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = undefined;
        align();
      });
    };

    align();
    const observer = new ResizeObserver(scheduleAlign);
    observer.observe(anchor);
    observer.observe(panel);
    window.addEventListener("resize", scheduleAlign, { passive: true });
    window.addEventListener("scroll", scheduleAlign, {
      capture: true,
      passive: true,
    });
    return () => {
      if (rafId !== undefined) window.cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener("resize", scheduleAlign);
      window.removeEventListener("scroll", scheduleAlign, true);
      panel.hidePopover?.();
    };
  }, [open, anchorRef, panelRef, gap]);
}
