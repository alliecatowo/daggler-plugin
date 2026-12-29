import type { Report } from "./constants.ts";
import {
  additionalReviewedActionPins,
  reviewedActionReleaseCommits,
} from "./schema.ts";

type ActionMetadata = {
  majors: readonly number[];
  required?: readonly string[];
  known?: readonly string[];
  extraInputs?: Record<number, readonly string[]>;
  exactExtraInputs?: Record<string, readonly string[]>;
  outputs?: readonly string[];
  cacheHint?: string;
  automaticCacheHint?: string;
  retiredMajors?: readonly number[];
};

// A deliberately small index of upstream action.yml descriptions. Entries apply
// to known release lines only. Immutable pins must be mapped to a reviewed release.
const catalog: Record<string, ActionMetadata> = {
  "actions/checkout": {
    majors: [4, 5, 6, 7],
    known: [
      "repository",
      "ref",
      "token",
      "ssh-key",
      "ssh-known-hosts",
      "ssh-strict",
      "ssh-user",
      "persist-credentials",
      "path",
      "clean",
      "filter",
      "sparse-checkout",
      "sparse-checkout-cone-mode",
      "fetch-depth",
      "fetch-tags",
      "show-progress",
      "lfs",
      "submodules",
      "set-safe-directory",
      "github-server-url",
    ],
    outputs: ["ref", "commit"],
  },
  "actions/setup-node": {
    majors: [4, 5, 6, 7],
    known: [
      "node-version",
      "node-version-file",
      "architecture",
      "check-latest",
      "registry-url",
      "scope",
      "token",
      "cache",
      "cache-dependency-path",
      "mirror",
      "mirror-token",
    ],
    extraInputs: {
      4: ["always-auth"],
      5: ["always-auth", "package-manager-cache"],
      6: ["always-auth", "package-manager-cache"],
      7: ["package-manager-cache", "allow-alpha"],
    },
    exactExtraInputs: {
      "v4.4.0": ["always-auth"],
      "v5.0.0": ["always-auth", "package-manager-cache"],
      "v6.0.0": ["always-auth", "package-manager-cache"],
      "v7.0.0": ["package-manager-cache"],
    },
    outputs: [
      "cache-hit",
      "node-version",
      "cache-primary-key",
      "cache-matched-key",
    ],
    cacheHint:
      "If this job installs dependencies, add with.cache for npm, yarn, or pnpm to reuse downloads. Set cache-dependency-path if the lockfile lives outside the repository root.",
    automaticCacheHint:
      "Package metadata can enable automatic caching. For explicit npm, yarn, or pnpm caching, set with.cache and point cache-dependency-path to any non-root lockfile.",
  },
  "actions/setup-python": {
    majors: [5, 6],
    known: [
      "python-version",
      "python-version-file",
      "cache",
      "architecture",
      "check-latest",
      "token",
      "cache-dependency-path",
      "update-environment",
      "allow-prereleases",
      "freethreaded",
    ],
    extraInputs: { 6: ["pip-version", "pip-install"] },
    outputs: ["cache-hit", "python-path", "python-version"],
    cacheHint:
      "If this job installs dependencies, add with.cache for pip, pipenv, or poetry to reuse downloads.",
  },
  "actions/upload-artifact": {
    majors: [4, 5, 6, 7],
    required: ["path"],
    outputs: ["artifact-id", "artifact-url", "artifact-digest"],
    retiredMajors: [1, 2, 3],
  },
  "actions/download-artifact": { majors: [], retiredMajors: [1, 2, 3] },
  "actions/cache": {
    majors: [4, 5],
    required: ["path", "key"],
    outputs: ["cache-hit"],
  },
  "aws-actions/configure-aws-credentials": {
    majors: [4, 5, 6],
    required: ["aws-region"],
  },
};

const reviewedPins = new Map<string, string>(
  Object.entries(reviewedActionReleaseCommits).map(([release, sha]) => [
    `${release.split("@")[0].toLowerCase()}@${sha.toLowerCase()}`,
    release.split("@")[1],
  ]),
);
for (const [pinned, tag] of Object.entries(additionalReviewedActionPins)) {
  reviewedPins.set(pinned.toLowerCase(), tag);
}

function actionMetadata(value: unknown) {
  if (typeof value !== "string") return;
  const trimmed = value.trim();
  const reference = /^([\w.-]+\/[\w.-]+(?:\/[^@\s]+)?)@([^@\s]+)$/.exec(
    trimmed.toLowerCase(),
  );
  if (!reference) return;
  const [, action, suppliedRef] = reference;
  if (!Object.hasOwn(catalog, action)) return;
  const metadata = catalog[action];
  const ref = reviewedPins.get(`${action}@${suppliedRef}`) ?? suppliedRef;
  const majorMatch = /^v(\d+)(?:\.\d+){0,2}(?:-[A-Za-z0-9.-]+)?$/.exec(ref);
  const major = majorMatch ? Number(majorMatch[1]) : NaN;
  return { action, suppliedRef, metadata, ref, major };
}

export function inspectActionInputs(
  value: string,
  withValue: unknown,
  path: (string | number)[],
  report: Report,
) {
  if (withValue != null && !(withValue instanceof Map)) {
    report(
      "STEP_WITH_MAPPING",
      "The step with field must be a YAML mapping.",
      [...path, "with"],
    );
    return;
  }
  const match = actionMetadata(value);
  if (!match) return;
  const { action, suppliedRef, metadata, ref, major } = match;
  const usesPath = [...path, "uses"];
  if (metadata.retiredMajors?.includes(major)) {
    report(
      "ACT002",
      `${action}@${suppliedRef} has been retired on GitHub.com. Review the action’s migration guide and upgrade before running there.`,
      usesPath,
      { severity: "warning" },
    );
  }
  if (!metadata.majors.includes(major)) return;
  const inputs = new Map<string, { key: string | number | boolean; value: unknown }>();
  if (withValue instanceof Map) {
    for (const [key, input] of withValue) {
      const textKey = String(key);
      inputs.set(textKey.toLowerCase(), {
        key:
          typeof key === "string" || typeof key === "number"
            ? key
            : textKey,
        value: input,
      });
    }
  }

  const exactExtraInputs = metadata.exactExtraInputs?.[ref];
  const extraInputs = exactExtraInputs ?? metadata.extraInputs?.[major] ?? [];
  const usesAutomaticCache = extraInputs.includes("package-manager-cache");
  const cacheHint = usesAutomaticCache
    ? metadata.automaticCacheHint
    : metadata.cacheHint;
  if (cacheHint && !inputs.has("cache") && !inputs.has("package-manager-cache"))
    report("ACT001", cacheHint, usesPath, { severity: "info" });

  for (const required of metadata.required ?? []) {
    const input = inputs.get(required);
    if (
      input?.value == null ||
      (typeof input.value === "string" && !input.value.trim())
    ) {
      report(
        "ACT003",
        `${action} requires a value for with.${required}.`,
        input && (typeof input.key === "string" || typeof input.key === "number")
          ? [...path, "with", input.key]
          : usesPath,
        { severity: "warning" },
      );
    }
  }

  if (!metadata.known) return;
  const knownInputs = [...metadata.known, ...extraInputs];
  for (const [input, { key }] of inputs) {
    if (knownInputs.includes(input)) continue;
    const displayKey = String(key).slice(0, 80).replace(/[\x00-\x1f\x7f]/g, "");
    const anchorPath =
      typeof key === "string" || typeof key === "number"
        ? [...path, "with", key]
        : [...path, "with"];
    report(
      "ACT004",
      `Check with.${displayKey} against the inputs supported by ${action}@${ref}.`,
      anchorPath,
      { severity: exactExtraInputs ? "warning" : "info" },
    );
  }
}

export function declaredActionOutputs(value: unknown) {
  const match = actionMetadata(value);
  if (match?.metadata.majors.includes(match.major) && match.metadata.outputs)
    return { action: match.action, names: match.metadata.outputs };
}
