import { Button } from "@openai/apps-sdk-ui/components/Button";
import {
  Branch,
  Check,
  ChevronDown,
  Search,
  X,
} from "@openai/apps-sdk-ui/components/Icon";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useAnchoredPopover } from "./use-anchored-popover";
import "./branch-picker.css";

export type RefKind = "branches" | "tags";
type RefOption = {
  value: string;
  name: string;
  default?: boolean;
};

export function BranchPicker({
  label,
  accessibleName = "Branch",
  selected,
  open,
  setOpen,
  kind = "branches",
  setKind,
  options,
  status,
  select,
  footer,
}: {
  label: string;
  accessibleName?: string;
  selected: string | undefined;
  open: boolean;
  setOpen: (value: boolean) => void;
  kind?: RefKind;
  setKind?: (value: RefKind) => void;
  options: RefOption[];
  status?: string;
  select: (value: string) => void;
  footer?: ReactNode;
}) {
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const [search, setSearch] = useState("");
  useAnchoredPopover(open, trigger, panel);

  useEffect(() => {
    if (open) searchField.current?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    function dismiss(event: PointerEvent) {
      if (
        event.target instanceof Node &&
        !panel.current?.contains(event.target) &&
        !trigger.current?.contains(event.target)
      )
        setOpen(false);
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen]);

  function close() {
    setOpen(false);
    trigger.current?.focus();
  }

  const matched = options.filter(({ name }) =>
    name.toLowerCase().includes(search.trim().toLowerCase()),
  );
  return (
    <div
      className="branch-picker"
      onBlur={(event) => {
        if (
          open &&
          event.relatedTarget &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          setOpen(false);
      }}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          close();
        }
      }}
    >
      <Button
        ref={trigger}
        className="branch-picker-trigger"
        size="sm"
        color="secondary"
        variant="outline"
        aria-label={accessibleName}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => {
          if (!open) setSearch("");
          setOpen(!open);
        }}
      >
        <Branch aria-hidden="true" />
        <span>{label}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      {open && (
        <div
          ref={panel}
          id={id}
          className="branch-picker-popover anchored-popover"
          popover="manual"
          role="region"
          aria-label={setKind ? "Switch branches or tags" : "Switch branches"}
        >
          <div className="branch-picker-heading">
            <h2>{setKind ? "Switch branches or tags" : "Switch branches"}</h2>
            <Button
              size="xs"
              color="secondary"
              variant="ghost"
              uniform
              aria-label="Close branch selector"
              onClick={close}
            >
              <X aria-hidden="true" />
            </Button>
          </div>
          <label className="branch-picker-search">
            <Search aria-hidden="true" />
            <input
              ref={searchField}
              type="search"
              value={search}
              placeholder={
                kind === "branches" ? "Find a branch…" : "Find a tag…"
              }
              aria-label={kind === "branches" ? "Find a branch" : "Find a tag"}
              onChange={(event) => setSearch(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowDown") return;
                const first = panel.current?.querySelector<HTMLButtonElement>(
                  ".branch-picker-options button",
                );
                if (first) {
                  event.preventDefault();
                  first.focus();
                }
              }}
            />
          </label>
          {setKind && (
            <div
              className="branch-picker-tabs"
              role="group"
              aria-label="Reference type"
            >
              {(["branches", "tags"] as const).map((value) => (
                <button
                  type="button"
                  key={value}
                  aria-pressed={kind === value}
                  onClick={() => setKind(value)}
                >
                  {value === "branches" ? "Branches" : "Tags"}
                </button>
              ))}
            </div>
          )}
          {status ? (
            <p className="branch-picker-status" role="status">
              {status}
            </p>
          ) : matched.length > 0 ? (
            <ul
              className="branch-picker-options"
              onKeyDown={(event) => {
                const buttons = [
                  ...(panel.current?.querySelectorAll<HTMLButtonElement>(
                    ".branch-picker-options button",
                  ) ?? []),
                ];
                const idx = buttons.indexOf(
                  document.activeElement as HTMLButtonElement,
                );
                if (idx < 0) return;
                if (event.key === "ArrowDown") {
                  event.preventDefault();
                  buttons[(idx + 1) % buttons.length]?.focus();
                } else if (event.key === "ArrowUp") {
                  event.preventDefault();
                  if (idx === 0) searchField.current?.focus();
                  else buttons[idx - 1]?.focus();
                }
              }}
            >
              {matched.map((item) => (
                <li key={item.value}>
                  <button
                    type="button"
                    aria-pressed={item.value === selected}
                    onClick={() => {
                      close();
                      select(item.value);
                    }}
                  >
                    <span className="branch-picker-check">
                      {item.value === selected && <Check aria-hidden="true" />}
                    </span>
                    <span>{item.name}</span>
                    {item.default && <small>default</small>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="branch-picker-status" role="status">
              No {kind} match{search.trim() ? " this search" : ""}.
            </p>
          )}
          {footer && <div className="branch-picker-footer">{footer}</div>}
        </div>
      )}
    </div>
  );
}
