# Contributing

Thanks for wanting to help. Here is the short version.

1. **Open an issue first.** Describe the bug or idea so we can agree on the approach before you spend time on code.
2. **Keep pull requests small.** One change per PR is easier to review and faster to merge.
3. **Use conventional commits.** For example `fix: handle empty input` or `feat: add dark mode`. PR titles should follow the same style.
4. **Run the project's checks** (tests, lint, type checks) before you push. See [Development](#development) below.
5. **Be kind.** Everyone here follows the [Code of Conduct](CODE_OF_CONDUCT.md).

Found a security problem? Please do not open a public issue. See [SECURITY.md](SECURITY.md).

## Development

The toolchain (Node 24, pnpm, actionlint) is pinned in `mise.toml` and every task runs through [mise](https://mise.jdx.dev/).

```sh
mise run bootstrap        # install the toolchain and locked dependencies, then build
mise run dev              # browser preview, widget build watcher and local MCP server
```

Before you push:

```sh
mise run typecheck        # typecheck workspace packages
mise run test             # run workspace tests
mise run format:check     # Prettier check (mise run format to fix)
mise run check            # all of the above plus the packaged plugin smoke test
```

CI runs the full suite with `mise run browser:install` followed by `mise run ci`, which adds the Chromium widget and design smoke tests.

By contributing, you agree that your contribution is licensed under the same license as the repository, the [PolyForm Small Business License 1.0.0](LICENSE).
