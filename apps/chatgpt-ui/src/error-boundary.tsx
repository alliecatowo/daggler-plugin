import { Component, type ErrorInfo, type ReactNode } from "react";

type State = { hasError: boolean; message: string };

export class ErrorBoundary extends Component<
  { children: ReactNode; fallbackTitle?: string },
  State
> {
  state: State = { hasError: false, message: "" };

  static getDerivedStateFromError(error: unknown): State {
    return {
      hasError: true,
      message:
        error instanceof Error
          ? error.message
          : "An unexpected rendering error occurred.",
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Daggler UI error boundary caught error", error, info);
  }

  render() {
    if (!this.state.hasError) return this.props.children;
    return (
      <main className="viewer-message" role="alert">
        <h1>{this.props.fallbackTitle ?? "Something went wrong"}</h1>
        <p>{this.state.message}</p>
        <button
          type="button"
          className="inline-link-button"
          onClick={() => this.setState({ hasError: false, message: "" })}
        >
          Try again
        </button>
      </main>
    );
  }
}
