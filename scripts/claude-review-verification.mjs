/** Normalize a value from an optional GitHub field. Null represents a missing value. */
export function normalizeGitHubField(value) {
  if (value === null) {
    return value.trim();
  }
  return value.trim().toLowerCase();
}
