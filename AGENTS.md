# AGENTS.md — pi-ssh-helper development guide

This file holds the rules agents follow when working in this repository. It takes precedence over global instructions and the root `AGENTS.md` (direct user instructions in the current session take highest priority).

## What this package does

Registers an SSH implementation on `pi-helper-core`'s **transport seam** so that every subprocess of `pi-ros-helper` / `pi-python-helper` / `pi-rust-helper` runs remotely. On top of that it provides 3 remote tools and 1 command.

```
extensions/index.ts   pi API only (tool and command registration)
src/commands/         /ssh-remote
src/tools/            ssh_host_status, ssh_detect_capabilities, ssh_exec
src/ssh/              transport (seam implementation), command/quote (remote shell assembly), profile/config (resolution), capability (probe), shell (one arbitrary shell line)
src/session.ts        activation state (installed only via a user command)
src/hosts.ts          config loading and profile resolution
```

## Contracts that must hold

1. **One seam**: remote routing goes only through the `CommandTransport` implementation in `src/ssh/transport.ts`. Do not create separate ssh execution paths in `src/tools/` or `src/commands/`.
2. **Quoting**: use only `shQuote`/`shJoin` when putting values into remote shell strings. The single exception is `ssh_exec`'s `command` (a shell line supplied by the user).
3. **Path mapping is fail-closed**: an unmappable cwd fails without executing. Never fall back to a different directory.
4. **Two-step check for remote mutations**: the caller argument `allowMutating: true` is mandatory, and a host can opt out with `allowMutating: false`. The default is `true`; never flip it without a user request. Risk is determined by `classifyCommand`.
5. **Activation is user-only**: do not make it possible for the model to install the transport itself (`/ssh-remote on` only).
6. **No environment passthrough**: never send the whole local `process.env`. Send only the per-call overlay.
7. **Container mode uses `docker exec -w`**: in container profiles, do not put `cd` into the script; specify the working directory with `-w` (Docker verifies it directly). The prelude and probe must also run inside the container; measuring from the host yields the false diagnosis "no ros2".
8. **pi API isolation**: `@earendil-works/pi-coding-agent` imports belong only in `extensions/` and the type/registration points of `src/tools/` and `src/commands/`. Decision logic must be testable without pi.

## Verification

```bash
npm run check     # this repository's only completion gate: test + typecheck + format:check + pack-check
```

- Confirm you **actually ran** it before declaring completion. A preview or dry-run is not a pass.
- Verify remote/SSH changes against a real sshd when possible. Without credentials, verify only up to the seam using the substitute `ssh` approach in `test/transport.test.ts`, and **report that real remote execution is unverified**.
- `test/integration.test.ts` is skipped in environments without ROS. Do not report a skip as a pass.
- Add a test that reproduces the failure first, then fix it.

## Docs and commits

- When user-visible behavior changes, update `README.md` and `[Unreleased]` in `CHANGELOG.md` together.
- Conventional Commits: English type prefix + Korean body.
- When facts written in the README change (test counts, support matrix), update the README as well.

## Do not

- Reimplement local read/write/edit/bash routing, SFTP, or port forwarding (out of scope for this package)
- Add verification-bypass options such as `StrictHostKeyChecking=no` or `UserKnownHostsFile=/dev/null`
- Let tests modify `~/.ssh/config` or `known_hosts`
- Add interactive password/passphrase authentication (it breaks the BatchMode contract)
- Commit tokens, keys, or personal paths in code, tests, or docs
