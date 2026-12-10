/** A local example for previewing static inspection without a GitHub account. */
export const WORKFLOW_EXAMPLE = `# Example workflow for Daggler's local preview.
name: Pull request checks
on: pull_request

permissions:
  contents: read

jobs:
  build:
    name: Build
    runs-on: ubuntu-latest
    steps:
      - name: Build the application
        run: echo 'Building the application'
  lint:
    name: Lint
    runs-on: ubuntu-latest
    steps:
      - name: Check formatting
        run: echo 'Checking formatting'
  test:
    name: Test
    needs: build
    runs-on: ubuntu-latest
    steps:
      - name: Run tests
        run: echo 'Running tests'
  verify:
    name: Verify
    needs: [lint, test]
    runs-on: ubuntu-latest
    steps:
      - name: Verify required checks
        run: echo 'Verifying required checks'
`;
