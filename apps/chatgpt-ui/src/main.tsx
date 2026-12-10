import "./styles.css";
import "@xyflow/react/dist/style.css";
import { createRoot } from "react-dom/client";
import { WorkflowViewer } from "./workflow-viewer";

createRoot(document.getElementById("root")!).render(<WorkflowViewer />);
