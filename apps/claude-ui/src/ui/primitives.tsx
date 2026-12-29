import {
  Component,
  useLayoutEffect,
  useRef,
  type ButtonHTMLAttributes,
  type ErrorInfo,
  type ReactNode,
} from "react";

export type ButtonVariant =
  "primary" | "outline" | "ghost" | "soft" | "danger" | "tab";

export function Button({
  variant = "outline",
  className,
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant }) {
  const classes = [
    "d-btn",
    `d-btn-${variant}`,
    variant === "tab" && "d-tab",
    className,
  ]
    .filter(Boolean)
    .join(" ");
  return <button type={type} className={classes} {...props} />;
}

export function Badge({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "success" | "warning" | "failure" | "info";
  children: ReactNode;
}) {
  return (
    <span className="d-badge" data-tone={tone}>
      {children}
    </span>
  );
}

export function Dialog({
  open,
  title,
  onClose,
  children,
}: {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (open && !node.open) node.showModal();
    if (!open && node.open) node.close();
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={ref}
      className="d-dialog"
      aria-label={title}
      onClose={onClose}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <div className="d-dialog-body">
        <div className="d-row" style={{ justifyContent: "space-between" }}>
          <h2 style={{ margin: 0, fontSize: 16 }}>{title}</h2>
          <Button variant="ghost" aria-label="Close dialog" onClick={onClose}>
            Close
          </Button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

export function DagglerIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <circle cx="6" cy="6" r="2.5" stroke="currentColor" strokeWidth="2" />
      <circle cx="18" cy="12" r="2.5" stroke="currentColor" strokeWidth="2" />
      <circle cx="6" cy="18" r="2.5" stroke="currentColor" strokeWidth="2" />
      <path
        d="M8.5 6.8L15.6 10.8M8.5 17.2L15.6 13.2"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

type BoundaryState = { error: Error | null };

export class ErrorBoundary extends Component<
  { children: ReactNode },
  BoundaryState
> {
  state: BoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): BoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Daggler for Claude UI error", error, info);
  }

  render() {
    if (this.state.error) {
      return (
        <main className="d-shell" style={{ padding: 24 }}>
          <div className="d-card" role="alert">
            <h1 style={{ margin: 0, fontSize: 18 }}>
              Daggler encountered an unexpected error
            </h1>
            <p style={{ margin: 0, color: "var(--d-text-muted)" }}>
              {this.state.error.message || "Reload the view to continue."}
            </p>
            <Button
              variant="primary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </Button>
          </div>
        </main>
      );
    }
    return this.props.children;
  }
}
