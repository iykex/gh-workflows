# GitHub Workflows (Orca plugin)

A sidebar panel and status bar item for GitHub Actions in the focused Orca workspace.

- **Runs**: recent runs (filter by workflow / current branch), pass/fail/active summary.
- **Workflows**: pass rate, median duration and a strip of the last 12 results per workflow.
- **Run detail**: Gantt-style job timeline, jobs → steps tree, re-run failed / re-run all / cancel.
- **Status bar**: `CI passing` / `N failing` / `N running` for the current branch, polled; optional
  desktop notification when a run finishes.

Uses the `gh` CLI and its existing login (`gh auth login`). The repo comes from the workspace's
`origin` remote, or from the "Repository override" setting.

```sh
orca plugin dev watch . --check --shot .orca/shots   # develop
orca plugin test .                                    # tests
```
