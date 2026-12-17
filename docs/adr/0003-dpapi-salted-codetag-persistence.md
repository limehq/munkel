# 0003. DPAPI Salted `codeTag` Persistence and Corrupt-State Recovery

- **Status:** accepted
- **Date:** 2026-12-08

## Context

Channel codes are the root secret from which both `groupId` and `messageKey` derive via HKDF-SHA256. In `state.json` v3, `IdentityStore` encrypted each channel code with Electron `safeStorage` (Windows DPAPI) into `codeEnc`, preserving undecryptable entries in `this.retained` so switching Windows profiles or transient unavailability did not silently drop channels. However, `addCircle`/`removeCircle` could not match or remove undecryptable `retained` entries (causing duplicates or zombie entries), corrupt `state.json` files were overwritten without backup, and stale `.tmp` files from crashed atomic writes accumulated.

## Decision

Upgrade `PersistedState` to `version: 4` in `apps/windows/src/main/identity-store.ts`:
1. Generate a 16-byte random `localSalt` per installation and store `codeTag = HMAC-SHA256(localSalt, normalizeCircleCode(code))` on each persisted channel entry. Protect `localSalt` itself at rest via DPAPI (`safeStorage`) into `localSaltEnc` when `safeStorage` is available (migrating plaintext `localSalt` on load without invalidating existing `codeTag`s), falling back to plaintext `localSalt` / `code` with a logged warning (`[identity] encryption unavailable`) if `safeStorage` is unavailable or fails.
2. Deduplicate and remove both decrypted `circles` and undecryptable `retained` entries by matching `codeTag` (while treating `codeTag` as optional on legacy undecryptable v3 `retained` entries until they can be decrypted and re-tagged).
3. Back up unreadable `state.json` files to non-overwriting `.corrupt` backups (`state.json.corrupt` or timestamped `state.json.corrupt-<timestamp>`, wrapped in `try/catch` rename/copy fallback) before resetting to `defaultState()`, and sweep stale `state.json.*.tmp` files on `load()`.
4. Centralize presence persistence in `AppState` (removing the duplicate `IdentityStore.patch` from `PresenceMonitor`) and serialize `joinCircle`, `leaveCircle`, and `setRelayUrl` per channel through a single async mutex (`withCircleLock`).

## Considered Options

- **Store plaintext `groupId` alongside `codeEnc`:** Rejected because `groupId` is the exact relay WebSocket/R2 identifier; storing it unencrypted in `state.json` would allow correlation against relay metadata or R2 keys even without DPAPI decryption.
- **Drop undecryptable entries on `load()`:** Rejected because temporary `safeStorage` unavailability or profile recovery would permanently lose joined channels.

## Consequences

- `codeTag` enables deterministic local matching and removal of undecryptable entries without exposing `code` or `groupId` on disk.
- Legacy v3 `retained` entries without a `codeTag` remain safely preserved in `this.retained` until decrypted under the original DPAPI user context, at which point v4 migration assigns their `codeTag`.
- `devEchoBroadcasts` is stripped on migration to v4 and replaced by `showOwnNotchMessages` (default `true`) and `preferredDisplayId` (`null`).
