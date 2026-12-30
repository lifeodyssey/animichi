---
root: false
targets:
  - "*"
globs:
  - "workers/**"
  - "infra/**"
  - "scripts/**"
  - ".github/**"
---
# Local machine safety and isolated `omp` execution

- **Zero Mac requests to `api.anitabi.cn`**: Never send requests to `api.anitabi.cn` (or
  `image.anitabi.cn`) from macOS via `curl`, scripts, browsers, or tests. Upstream traffic is owned
  exclusively by the deployed egress service; inspect real upstream payloads solely from the staging
  database `raw_anitabi` table (or the pinned reference in `docs/api-reference/anitabi-api.md`).
- **Isolated `omp` (`oh-my-pi`) execution**: On this public repository, run `omp` on local macOS
  only, strictly pinned to `--model stencil/deepseek/deepseek-v4.1-flash`, and always invoke it with
  `env -u PI_CODING_AGENT_DIR --session-dir <isolated-dir>` so `~/.pi/agent` is never read from or
  polluted.
- **Keychain and deletion safety**: Never run keychain-mutating `security` subcommands
  (`lock-keychain`, `unlock-keychain`, `list-keychains -s`, `default-keychain -s`,
  `create-keychain`, `delete-keychain`) or broad process kills (`pkill`, `killall`); terminate only
  specific child PIDs you started. Perform zero automatic deletion of directories, worktrees, git
  branches, or data without explicit item-by-item owner approval.
