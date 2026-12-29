import { useRef, useState, type DragEvent } from "react";
import "./workflow-step-order.css";

const stepDragType = "application/x-daggler-step";

type Target = { documentId: string; revision: number; jobId: string | null };

export function useStepOrder(
  target: Target,
  enabled: boolean,
  move: (jobId: string, from: number, to: number) => Promise<void>,
) {
  const drag = useRef<(Target & { index: number }) | null>(null);
  const [insertion, setInsertion] = useState<number | null>(null);

  function end() {
    drag.current = null;
    setInsertion(null);
  }

  function canDrop(event: DragEvent) {
    const active = drag.current;
    return (
      enabled &&
      active &&
      active.documentId === target.documentId &&
      active.revision === target.revision &&
      active.jobId === target.jobId &&
      event.dataTransfer.types.includes(stepDragType)
    );
  }

  function insertionAt(event: DragEvent, index: number) {
    const rect = event.currentTarget.getBoundingClientRect();
    return index + Number(event.clientY > rect.top + rect.height / 2);
  }

  return {
    handle(index: number) {
      return {
        draggable: enabled,
        onDragStart(event: DragEvent) {
          if (!enabled) return;
          drag.current = { ...target, index };
          event.dataTransfer.effectAllowed = "move";
          event.dataTransfer.setData(stepDragType, String(index));
        },
        onDragEnd: end,
      };
    },
    list: {
      onDragLeave(event: DragEvent) {
        if (event.relatedTarget instanceof Node) {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            setInsertion(null);
          }
          return;
        }
        const rect = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom
        ) {
          setInsertion(null);
        }
      },
    },
    row(index: number) {
      return {
        "data-step-insertion":
          insertion === index
            ? "before"
            : insertion === index + 1
              ? "after"
              : undefined,
        onDragOver(event: DragEvent) {
          if (!canDrop(event)) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "move";
          setInsertion(insertionAt(event, index));
        },
        onDrop(event: DragEvent) {
          if (!canDrop(event) || !drag.current?.jobId) return;
          event.preventDefault();
          const { jobId, index: from } = drag.current;
          const slot = insertionAt(event, index);
          const to = slot - Number(from < slot);
          end();
          if (to !== from) void move(jobId, from, to);
        },
      };
    },
  };
}
