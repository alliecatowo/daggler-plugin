import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useId, useRef, useState } from "react";
import "./run-destinations.css";

type Destination = "local" | "cloud" | "simulate";

export function RunDestinations({
  local,
  localDraft,
  cloud,
  select,
}: {
  local: boolean;
  localDraft: boolean;
  cloud: boolean;
  select: (destination: Destination) => void;
}) {
  const [open, setOpen] = useState(false);
  const node = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !node.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  function choose(value: Destination) {
    setOpen(false);
    select(value);
    trigger.current?.focus();
  }
  return (
    <div
      ref={node}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          setOpen(false);
          trigger.current?.focus();
        }
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
    >
      <Button
        ref={trigger}
        size="sm"
        color="primary"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        Run <span aria-hidden="true">⌄</span>
      </Button>
      {open && (
        <div
          className="destination-popover"
          id={id}
          role="group"
          aria-label="Run destination"
        >
          <button
            type="button"
            disabled={!local}
            onClick={() => choose("local")}
          >
            <strong>Run locally</strong>
            <small>
              {local
                ? localDraft
                  ? "Unsaved draft · act · Docker"
                  : "act · Docker"
                : "Open a file in a paired checkout"}
            </small>
          </button>
          <button
            type="button"
            disabled={!cloud}
            onClick={() => choose("cloud")}
          >
            <strong>Run in cloud</strong>
            <small>
              {cloud ? "GitHub Actions" : "Requires an approved GitHub ref"}
            </small>
          </button>
          <button type="button" onClick={() => choose("simulate")}>
            <strong>Simulate</strong>
            <small>Preview triggers and dependencies</small>
          </button>
        </div>
      )}
    </div>
  );
}
