import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";
import { ErrorBoundary } from "./ui/primitives";
import {
  isClaudeEmbeddedHost,
  useEmbeddedClaudeBridge,
  useStandaloneClaudeBridge,
} from "./use-claude-app";
import { WorkflowWorkspace } from "./workflow-workspace";

function EmbeddedClaudeApp() {
  const bridge = useEmbeddedClaudeBridge();
  return <WorkflowWorkspace bridge={bridge} />;
}

function StandaloneClaudeApp() {
  const bridge = useStandaloneClaudeBridge();
  return <WorkflowWorkspace bridge={bridge} />;
}

const embedded = isClaudeEmbeddedHost();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      {embedded ? <EmbeddedClaudeApp /> : <StandaloneClaudeApp />}
    </ErrorBoundary>
  </StrictMode>,
);
