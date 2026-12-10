import { WORKFLOW_EXAMPLE } from "@daggler/workflow";

export const fixtureRepositories = [
  { account: "daggler-demo", name: "automation", private: false },
  { account: "daggler-demo", name: "component-library", private: true },
  { account: "release-lab", name: "release-playground", private: false },
] as const;

export const fixtureRefs = {
  branches: ["main", "develop", "release/v1"],
  tags: ["v1.1.0", "v1.0.0"],
} as const;
export type FixtureRef =
  | { kind: "branches"; name: (typeof fixtureRefs.branches)[number] }
  | { kind: "tags"; name: (typeof fixtureRefs.tags)[number] };
export const fixturePaths = [
  ".github/workflows/ci.yml",
  ".github/workflows/lint.yml",
  ".github/workflows/release.yml",
] as const;

export type WorkspaceFixture = {
  repository: (typeof fixtureRepositories)[number]["name"];
  ref: FixtureRef;
  path: (typeof fixturePaths)[number];
};

export const defaultFixture: WorkspaceFixture = {
  repository: "automation",
  ref: { kind: "branches", name: "main" },
  path: ".github/workflows/ci.yml",
};

export function fixtureSource({ repository, ref, path }: WorkspaceFixture) {
  const { name: refName } = ref;
  if (
    path === defaultFixture.path &&
    refName === "main" &&
    repository === defaultFixture.repository
  )
    return WORKFLOW_EXAMPLE;
  const name = path.endsWith("/ci.yml")
    ? "CI"
    : path.endsWith("/lint.yml")
      ? "Lint"
      : "Release";
  if (name === "CI")
    return WORKFLOW_EXAMPLE.replace(
      /^name:.*$/m,
      `name: CI (${repository}, ${refName})`,
    );
  return `name: ${name} (${repository}, ${refName})
on: [workflow_dispatch, pull_request]
permissions:
  contents: read
jobs:
  ${name.toLowerCase()}:
    name: ${name}
    runs-on: ubuntu-latest
    steps:
      - name: Check workflow
        run: echo "Fixture check passed"
`;
}
