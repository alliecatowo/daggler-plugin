import { parseDocument } from "yaml";

type Triggers = Map<string, unknown>;
const literalBranch = /^[a-zA-Z0-9_.\/-]+$/;

/**
 * Parse the narrow workflow trigger forms supported by sandbox publication.
 * The only automatic event supported here is a push to explicitly named refs.
 */
export function sandboxPublicationTriggers(
  source: string,
  branch: string,
): Triggers | undefined {
  try {
    const document = parseDocument(source, {
      prettyErrors: false,
      strict: true,
      version: "1.2",
    });
    if (
      document.errors.length ||
      document.warnings.length ||
      document.directives?.yaml.version !== "1.2"
    )
      return;

    const root: unknown = document.toJS({ mapAsMap: true, maxAliasCount: 0 });
    if (
      !(root instanceof Map) ||
      [...root.keys()].some((key) => typeof key !== "string" || key === "<<")
    )
      return;

    const on: unknown = root.get("on");
    const triggers: Triggers =
      typeof on === "string"
        ? new Map([[on, null]])
        : Array.isArray(on) &&
            on.every((event) => typeof event === "string") &&
            new Set(on).size === on.length
          ? new Map(on.map((event) => [event, null]))
          : on instanceof Map
            ? on
            : new Map();
    if (!triggers.size) return;
    for (const [event, options] of triggers) {
      if (event === "workflow_dispatch") {
        if (options !== null && !(options instanceof Map)) return;
        continue;
      }
      if (event !== "push" || !(options instanceof Map) || options.size !== 1)
        return;
      const branches: unknown = options.get("branches");
      if (
        !Array.isArray(branches) ||
        !branches.length ||
        !branches.every(
          (name) =>
            typeof name === "string" &&
            literalBranch.test(name) &&
            name !== branch,
        )
      )
        return;
    }
    return triggers;
  } catch {
    return;
  }
}
