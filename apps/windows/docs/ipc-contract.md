# `apps/windows` IPC contract

This document describes the renderer ↔ main-process contract for the Munkel
Windows Electron app.

> **Single source of truth:** the actual channel name strings live in
> `apps/windows/src/shared/ipc-channels.ts` (`IPC_CHANNELS` for renderer→main
> invokes, `PUSH_CHANNELS` for main→renderer pushes) and `apps/windows/src/shared/types.ts`.
> This document mirrors those constants 1:1.

## Renderer → Main (invokable)

All renderer-to-main calls go through `window.electronAPI` and are handled in
the main process by `ipcMain.handle(...)`. Every privileged handler validates
the calling `BrowserWindow` against its allowed window scope.

| Channel | Signature | Handler location | Notes |
|---------|-----------|------------------|-------|
| `hide-window` | `() => Promise<void>` | `main.ts` | Hides the `BrowserWindow` that sent the request. |
| `show-palette` | `() => Promise<void>` | `main.ts` | **Menu-only.** Shows and positions the quick-send palette on the preferred display. |
| `quit-app` | `() => Promise<void>` | `main.ts` | **Menu-only.** Quits the application. |
| `join-circle` | `(code: string, relayUrl?: string) => Promise<void>` | `session-handlers.ts` | **Menu-only.** Join or create a channel (`relayUrl` validated: `wss://` in packaged builds, `ws://` loopback-only in dev). |
| `leave-circle` | `(code: string) => Promise<void>` | `session-handlers.ts` | **Menu-only.** Leave a channel (serialized via `withCircleLock`). |
| `send-chat` | `(code: string, text: string, to?: string) => Promise<SendResult>` | `session-handlers.ts` | **Menu, palette, or notch.** Encrypt and send a chat message. Distinguishes `notchWindow` (`source: 'notch-reply'`, silent own-history append) from `menuWindow`/`paletteWindow` (`source: 'gui'`, wakes notch when `showOwnNotchMessages` is `true`). |
| `send-images` | `(code: string, paths: string[], caption: string, to?: string) => Promise<SendResult>` | `session-handlers.ts` | **Menu or palette only** (`isImagePasteSender`). Read, AVIF-transcode, seal, and upload up to 8 images; send the album payload. On success, deletes owned clipboard temp files inside `clipboardTempDir.dirs()`; on failure, retains them for retry. `skipped?` reports per-image skips. |
| `update-profile` | `(displayName: string, avatar?: string) => Promise<void>` | `session-handlers.ts` | **Menu-only.** Clamps `displayName` (`clampMessageText`) and caps `avatar` (`256 KiB`), persists, and broadcasts profile. |
| `set-presence-status` | `(status: PresenceStatus) => Promise<void>` | `session-handlers.ts` | **Menu-only.** Validates `'online' \| 'dnd' \| 'away'` and updates `PresenceMonitor`. |
| `set-relay-url` | `(code: string, relayUrl: string) => Promise<void>` | `session-handlers.ts` | **Menu-only.** Validates URL, constructs/connects new `GroupSession` before persisting, then replaces the old session under `withCircleLock`. |
| `get-state` | `() => Promise<StateUpdate>` | `session-handlers.ts` | **Menu, palette, or notch.** Returns current identity and channels. |
| `select-images` | `() => Promise<string[] \| undefined>` | `session-handlers.ts` | **Menu or palette only.** Opens system file picker for images. Returns `undefined` when cancelled. |
| `save-clipboard-image` | `() => Promise<string \| null>` | `session-handlers.ts` (`clipboard-image-save.ts`) | **Menu or palette only.** Reads OS clipboard image via Electron `clipboard`, checks `MAX_CLIPBOARD_PIXELS` (`8 × 2048²`), writes `munkel-clipboard-*.png` in a private per-instance directory (`munkel-clipboard-dir-XXXXXX`), tracks the path in `ownedClipboardTempPaths` (FIFO cap `200`) and `clipboardTempDir.dirs()`. |
| `discard-clipboard-image` | `(filePath: string) => Promise<boolean>` | `session-handlers.ts` (`clipboard-image-save.ts`) | **Menu or palette only.** Immediately unlinks a clipboard temp attachment when the user clicks `×`, strictly gated on `ownedClipboardTempPaths` membership, naming check, and `clipboardTempDir.dirs()` containment. |
| `github-logout` | `() => Promise<void>` | `session-handlers.ts` | **Menu-only.** Clears persisted `githubLogin` + avatar, keeps `displayName`, and broadcasts profile. |
| `start-github-login` | `() => Promise<void>` | `main.ts` | **Menu-only.** Starts the GitHub OAuth device flow. Access tokens stay in main-process RAM only. |
| `cancel-github-login` | `() => Promise<void>` | `main.ts` | **Menu-only.** Cancels any in-flight GitHub device-flow attempt and resets state to `idle`. |
| `check-for-updates` | `() => Promise<{ ok: boolean }>` | `main.ts` | **Menu-only.** Triggers an update check via `electron-updater`. No-op (`{ ok: false }`) in dev or unauthorized callers. |
| `install-update` | `() => Promise<{ ok: boolean }>` | `main.ts` | **Menu-only.** Begins install confirmation / restart for a `downloaded` update. |
| `confirm-install-update` | `() => Promise<{ ok: boolean }>` | `main.ts` | **Menu-only.** Confirms and executes `quitAndInstall` from the `confirm` phase. |
| `cancel-install-update` | `() => Promise<{ ok: boolean }>` | `main.ts` | **Menu-only.** Cancels the `confirm` prompt and returns to `downloaded`. |
| `get-launch-at-login` | `() => Promise<boolean>` | `main.ts` | **Menu-only.** Returns persisted opt-in autostart preference (`default false`). |
| `set-launch-at-login` | `(enabled: boolean) => Promise<boolean>` | `main.ts` (`login-item.ts`) | **Menu-only.** Applies `app.setLoginItemSettings` (skipped in dev) and persists on success. |
| `notch-begin-reply` | `() => Promise<void>` | `main.ts` | **Notch-only.** Promotes notch window to focusable and focuses it for inline reply input. |
| `notch-end-reply` | `() => Promise<void>` | `main.ts` | **Notch-only.** Blurs the notch and restores `focusable: false`. |
| `notch-set-interactive` | `(interactive: boolean) => Promise<void>` | `main.ts` | **Notch-only.** Updates `notchInteractive` via `syncNotchMouseInteractiveState`; `false` force-disarms hover-"C" copy. |
| `notch-empty` | `() => Promise<void>` | `main.ts` | **Notch-only.** Triggers `requestNotchHide` when history becomes empty. |
| `notch-resize` | `(contentHeight: number) => Promise<void>` | `main.ts` | **Notch-only.** Resizes notch window height clamped to `[40, 480]` px (no-op while `previewActive`). |
| `notch-set-hover-copy` | `(active: boolean) => Promise<boolean>` | `main.ts` (`hover-copy-shortcut.ts`) | **Notch-only.** Arms/disarms the OS-level `"C"` `globalShortcut` while hovering without active reply; `true` also acts as an activity ping (`15 s` idle disarm). |
| `notch-set-preview-active` | `(active: boolean) => Promise<void>` | `main.ts` | **Notch-only.** Widens notch window to `display.workArea` and focuses for preview (`Escape`/click-out), or restores `compactBounds` and `focusable: false`. |
| `fetch-full-image` | `(code: string, r2Key: string) => Promise<{ ok: true; data: string; mime: string } \| { ok: false; error: string }>` | `session-handlers.ts` | **Menu, palette, or notch** (`isAppWindowSender`). Validates `BLOB_KEY_REGEX.test(r2Key)`, downloads & decrypts the blob, and returns base64 data + preserved `mime` (`'image/gif'` or `'image/avif'`). |
| `open-external-url` | `(url: string) => Promise<boolean>` | `main.ts` | **Notch or menu only.** Parses `url` strictly (`http:`/`https:` only, no credentials, no control/whitespace chars, no UNC paths) and opens via `shell.openExternal`. |
| `get-auto-update-check` | `() => Promise<boolean>` | `main.ts` | **Menu-only.** Returns persisted "Check Automatically" preference (default `true`). |
| `set-auto-update-check` | `(enabled: boolean) => Promise<boolean>` | `main.ts` | **Menu-only.** Persists preference and toggles the 24h update check loop without dropping listeners. |
| `get-palette-hotkey` | `() => Promise<string \| null>` | `main.ts` | **Menu-only.** Returns the currently confirmed `globalShortcut` accelerator or `null` if unbound. |
| `set-palette-hotkey` | `(accelerator: string) => Promise<{ ok: boolean; accelerator: string \| null; error?: 'invalid-accelerator' \| 'registration-failed' \| 'rollback-failed' }>` | `main.ts` (`palette-hotkey.ts`) | **Menu-only.** Rebinds global palette hotkey with rollback / default auto-heal; returns actual confirmed binding. |
| `get-last-palette-target` | `() => Promise<LastPaletteTarget>` | `main.ts` | **Palette-only.** Returns persisted `{ channel, member }` for pre-selecting on palette open. |
| `set-last-palette-target` | `(target: LastPaletteTarget) => Promise<void>` | `main.ts` | **Palette-only.** Persists last navigated `{ channel, member }`. |
| `get-show-own-messages` | `() => Promise<boolean>` | `main.ts` | **Menu-only.** Returns `"Show sent messages in notch"` (`showOwnNotchMessages`, default `true`). |
| `set-show-own-messages` | `(enabled: boolean) => Promise<boolean>` | `main.ts` | **Menu-only.** Persists `"Show sent messages in notch"` preference. |
| `get-displays` | `() => Promise<DisplayInfo[]>` | `main.ts` | **Menu-only.** Lists connected displays (`id`, `label`, `isPrimary`). |
| `get-preferred-display` | `() => Promise<number \| null>` | `main.ts` | **Menu-only.** Returns persisted `preferredDisplayId` (`null` = primary display). |
| `set-preferred-display` | `(displayId: number \| null) => Promise<boolean>` | `main.ts` | **Menu-only.** Validates numeric `displayId` or `null`, persists it, and repositions notch and palette windows. |
| `show-about` | `() => Promise<void>` | `main.ts` | **Menu-only.** Hides `menuWindow` and shows the native About Munkel `dialog.showMessageBox`. |
| `get-is-dev` | `() => Promise<boolean>` | `main.ts` | Returns `!app.isPackaged` (unspoofable dev gate). |
| `get-allow-in-screenshots` | `() => Promise<boolean>` | `main.ts` | **Menu-only AND `isDev`.** Returns `allowInScreenshots` (always `false` in packaged builds). |
| `set-allow-in-screenshots` | `(enabled: boolean) => Promise<boolean>` | `main.ts` | **Menu-only AND `isDev`.** Toggles `setContentProtection(!enabled)` across all three windows in dev builds only. |

## Main → Renderer (push)

Main pushes events to renderer windows via `webContents.send(...)` and the
renderer registers listeners through `window.electronAPI`.

| Channel | Payload | Purpose |
|---------|---------|---------|
| `state-update` | `StateUpdate` | Broadcast current identity and channels to menu, palette, and notch windows. |
| `github-login-state` | `GitHubLoginState` | Push the GitHub login UI state to the menu window only. |
| `update-state` | `UpdateState` | Push auto-update phase/progress/errors to menu and palette windows (also updates tray badge). |
| `notch-message` | `NotchMessage` | New incoming or own-echoed message for the notch widget (`isOwn?`, `silent?`, `senderMemberId?`, `recipientMemberId?`, `images?`, `sentAt?`). |
| `notch-show` | *none* | Tell the notch window to animate in. |
| `notch-hide` | *none* | Tell the notch window to animate out. |
| `notch-update` | `NotchMessage` | Update the message shown by the notch widget (`NotchWidget` guards `replyingToRef.current` so incoming updates never flip `replyPrivate` mid-typing). |
| `notch-reopen` | *none* | Reserved fallback channel for cursor-polling reopen logic. Keep wired even if currently idle. |
| `notch-copy-hovered` | *none* | Fired when the hover-"C" `globalShortcut` triggers while armed; `NotchWidget` copies the hovered image (if `hoveredImageID` is set), hovered row, or newest message. |
| `relay-error` | `string` | Relay or session error message pushed to menu and palette windows (`app-store.tsx` surfaces a dismissible banner in `MenuWindow`). |
| `palette-show` | *none* | Pushed to `paletteWindow` each time it is shown so it resets search query and re-resolves the remembered target. |
| `palette-hide` | *none* | Pushed to `paletteWindow` before hiding so it clears any active compose draft, attachments, and error (`clearCompose()`). |

## Types

```ts
type PresenceStatus = 'online' | 'dnd' | 'away';

type WindowType = 'menu' | 'notch' | 'palette';

type SendSource = 'gui' | 'notch-reply' | 'cli';

interface DisplayInfo {
  id: number;
  label: string;
  isPrimary: boolean;
}

interface LastPaletteTarget {
  channel: string | null;
  member: string | null;
}

type SkippedImage = { path: string; reason: string };

type SendResult =
  | { ok: true; skipped?: SkippedImage[]; echoed?: true }
  | { ok: false; error: string; skipped?: SkippedImage[] };

interface Member {
  memberId: string;
  displayName?: string;
  avatar?: string;
  avatarURL?: string;
  joinedAt: string;
  status?: PresenceStatus;
}

interface CircleState {
  code: string;
  groupId: string;
  isConnected: boolean;
  members: Member[];
  relayUrl: string;
}

interface IdentityState {
  memberId: string;
  displayName: string;
  avatar?: string;
  githubLogin?: string;
  presenceStatus: PresenceStatus;
  effectiveStatus: PresenceStatus;
}

interface StateUpdate {
  identity: IdentityState;
  circles: CircleState[];
}

type GitHubLoginPhase = 'idle' | 'requesting' | 'awaiting' | 'fetching' | 'failed';

interface GitHubLoginState {
  phase: GitHubLoginPhase;
  userCode?: string;
  error?: string;
}

type UpdatePhase =
  | 'idle'
  | 'checking'
  | 'available'
  | 'downloading'
  | 'downloaded'
  | 'confirm'
  | 'error';

interface UpdateState {
  phase: UpdatePhase;
  version?: string;
  progress?: number;
  error?: string;
}

interface IncomingImage {
  id: string;       // = r2Key
  thumb: string;    // base64 AVIF thumbnail
  width: number;
  height: number;
  mime?: string;    // original MIME type (e.g. 'image/gif' for animation parity)
}

interface NotchMessage {
  sender: string;
  senderMemberId?: string;
  recipientMemberId?: string;
  text: string;
  isDirect: boolean;
  group: string;
  groupColor: string;
  receivedAt: string;
  sentAt?: string;
  images?: IncomingImage[];
  silent?: boolean;
  isOwn?: boolean;
}
```

## Control pipe contract (CLI → Main)

The Windows app generates a fresh per-launch pipe/socket address via
`generatePipeName()` (`\\.\pipe\Munkel-<user>-<32-hex>` on Windows;
`$XDG_CONFIG_HOME/munkel/control-<32-hex>.sock` on POSIX, unlinked on
`before-quit`) and publishes it via `writeControlPipeName()` to the user-private
discovery file (`%LOCALAPPDATA%\Munkel\control.pipe` on Windows; mode `0o700`/`0o600`
on POSIX). `readControlPipeName()` fails closed (returns `null` when missing or
empty, with no fallback to `buildPipeName()`). The CLI (`apps/cli/src/munkel.ts`)
re-reads `control.pipe` dynamically on each attempt and probes readiness with
`probeControlPipe()` (`MUNKEL_PIPE` overrides discovery for tests). Both
`createControlServer` and `createControlClient` enforce one newline-delimited
JSON request/response per connection and a `64 KiB` (`MAX_CONTROL_LINE_BYTES`)
line cap.

### `ControlRequest`

| Property | Type | Description |
|----------|------|-------------|
| `action` | `string` | Command to execute (`"send"` or `"groups"`). |
| `group?` | `string` | Target channel code or unique prefix (optional for `dm` and `munkel image <recipient>`). |
| `to?` | `string` | Recipient display name / `memberId` prefix, or broadcast alias (`"all"`, `"*"`). |
| `text?` | `string` | Message text or image caption (clamped via `clampMessageText`). |
| `imagePaths?` | `string[]` | Absolute paths to image files (up to 8; jpg/jpeg, png, webp, avif). The app reads, seals, and uploads them so image bytes never cross the pipe. |

### `ControlResponse`

| Property | Type | Description |
|----------|------|-------------|
| `ok` | `boolean` | Whether the command succeeded. |
| `error?` | `string` | User-facing error message when `ok` is `false`. |
| `warning?` | `string` | Partial-success warning (e.g. skipped images). |
| `skipped?` | `SkippedImage[]` | Per-image skip details when some album entries failed. |
| `groups?` | `ControlGroupInfo[]` | List of joined channels for `"groups"` (or disambiguation candidates). |

```ts
interface ControlGroupInfo {
  code: string;
  connected: boolean;
  members: string[];
}
```

## Security notes

- Raw `messageKey` values never leave the main process.
- GitHub OAuth access tokens stay in main-process RAM only and are never sent over IPC.
- All three `BrowserWindow`s enforce `setWindowOpenHandler(() => ({ action: 'deny' }))` and `will-navigate` origin/file-path lockdown (`window-security.ts`).
- `preload.ts` exposes a typed allowlist (`window.electronAPI`) and never exposes `ipcRenderer`.
- `notchWindow` cannot invoke `select-images`, `send-images`, `save-clipboard-image`, `discard-clipboard-image`, or any settings/channel mutation channel.
- `r2Key` inputs are validated against `BLOB_KEY_REGEX` in `GroupSession`, `downloadBlob`, and `uploadBlob`.
