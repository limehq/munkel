# 0002. Fail-Closed Randomized Control Pipe Discovery

- **Status:** accepted
- **Date:** 2026-12-08

## Context

The `munkel` CLI communicates with the running Windows desktop app over a local named pipe (`\\.\pipe\Munkel-<user>-<hex>` on Windows, `control-<hex>.sock` on POSIX). Previously, `readControlPipeName()` in `packages/shared-wire/src/control.ts` fell back to a predictable address (`buildPipeName()` → `\\.\pipe\Munkel-<user>-Control`) when the discovery file (`control.pipe`) was absent, and `apps/cli/src/munkel.ts` captured the pipe path once at startup before auto-launching the app and waited via a no-op probe (`waitForTransport()`).

## Decision

Make `readControlPipeName()` fail closed by returning `string | null` (returning `null` whenever `control.pipe` is missing or empty) with no fallback to `buildPipeName()`. To keep CLI cold-start auto-launch working, `apps/cli/src/munkel.ts` resolves the pipe path dynamically on every send/probe attempt (unless `MUNKEL_PIPE` is explicitly set) and `waitForTransport()` probes readiness with `probeControlPipe()` (`net.connect` check in `packages/shared-wire/src/transport.ts`) until `control.pipe` is written and accepting connections. Both `createControlServer` and `createControlClient` enforce a `64 KiB` (`MAX_CONTROL_LINE_BYTES`) line limit, `ControlClient.close()` destroys active sockets on timeout, and the Windows main process unlinks POSIX `.sock` files on `before-quit` while masking pipe names in dev logs.

## Considered Options

- **Keep predictable `buildPipeName()` fallback:** Rejected because any local process could pre-squat or target the static pipe name when `control.pipe` is absent or stale.
- **Read `control.pipe` once at CLI process start:** Rejected because cold-start auto-launch (`launchApp()`) spawns the desktop app *after* the initial lookup, so the newly generated pipe name would never be discovered.

## Consequences

- `control.pipe` lives in the user-private config directory (`%LOCALAPPDATA%\Munkel\control.pipe` on Windows; `$XDG_CONFIG_HOME/munkel/control.pipe` with `0o700`/`0o600` on POSIX) and is the sole discovery mechanism when `MUNKEL_PIPE` is unset.
- On Windows, named-pipe namespace enumeration by same-user processes remains governed by Windows default profile/libuv security descriptors; cross-user DACL isolation remains a manual Windows verification gate.
