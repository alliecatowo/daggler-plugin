import "./styles.css";
import "@xyflow/react/dist/style.css";
import { createRoot } from "react-dom/client";
import { ErrorBoundary } from "./error-boundary";
import { WorkflowViewer } from "./workflow-viewer";

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary fallbackTitle="Daggler failed to render">
    <WorkflowViewer />
  </ErrorBoundary>,
);
