export const file = {
  sourceKind: "provided",
  path: ".github/workflows/ci.yml",
  source: `name: CI
on: [push, pull_request, workflow_dispatch]
permissions: write-all
jobs:
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - name: Build
        run: echo "Build"
  typecheck:
    name: Typecheck
    needs: build
    runs-on: ubuntu-latest
    steps:
      - name: Checkout
        uses: actions/checkout@v7
      - name: Install
        run: npm ci
      - name: Check types
        run: npm run typecheck
  test:
    name: Test
    needs: build
    runs-on: ubuntu-latest
    steps:
      - name: Test
        run: echo "Test"
`,
};

export const runOrigin = {
  owner: "sample",
  repo: "sandbox",
  runId: 89,
  attempt: 2,
  headSha: "1".repeat(40),
};

export const repositoryWorkflowOrigin = {
  owner: "sample",
  repo: "sandbox",
  workflowId: 78,
  expectedRepositoryId: 21,
  ref: "refs/heads/main",
  path: ".github/workflows/nightly.yml",
  headSha: "2".repeat(40),
};

export const repositoryWorkflowSource =
  "name: Nightly checks\non: workflow_dispatch\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo nightly\n";
