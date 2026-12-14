// A private draft can start without jobs. Static validation still reports
// that a job is required before this can run.
export const BLANK_WORKFLOW =
  "name: Workflow\non: workflow_dispatch\npermissions:\n  contents: read\njobs: {}\n";
