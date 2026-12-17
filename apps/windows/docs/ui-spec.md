# Munkel Windows UI Specification

This document describes the Windows-native Electron UI (`apps/windows/src/renderer/`)
mirroring the macOS Munkel UI (`apps/macos/Sources/MunkelApp/`).

## Design principles

- **Always dark.** `:root` sets `color-scheme: dark`; all surfaces are black or
  dark translucent regardless of Windows Light/Dark mode.
- **Frosted glass.** Translucent panels with `backdrop-filter: blur(20px) saturate(180%)`
  sit on top of the desktop so wallpaper color shows through subtly.
- **Rounded, pill-shaped containers.** The notch is a floating top-center tab;
  the menu is a rounded popover; the palette is a rounded spotlight.
- **White text hierarchy.** Primary text at ~96% white, secondary at ~65%,
  tertiary at ~45%.
- **Stable, deterministic colors.** Avatars and channel dots derive colors
  deterministically so every sender/channel looks the same across sessions.
- **Channel terminology.** User-facing UI copy uses **channel** / **channels**
  (`word-word-word-word-NN` English codes on Windows) while internal IPC/state keys remain stable.

## Color palette

### Surfaces

| Token | Value | Usage |
|-------|-------|-------|
| `--munkel-bg` | `#0b0b0d` | App background (rarely visible) |
| `--munkel-surface` | `rgba(18, 18, 20, 0.98)` | Frosted panel fill (menu, palette, dialogs) |
| `--munkel-border` | `rgba(255, 255, 255, 0.10)` | Hairline borders |
| `--munkel-accent` | `#0a84ff` | Primary action, selection, unread dot |
| `--munkel-accent-soft` | `rgba(10, 132, 255, 0.25)` | Selected row / active display option fill |
| `.notch-widget` fill | `rgba(8, 8, 10, 0.99)` | Notch pill fill |

### Text

| Token | Value | Usage |
|-------|-------|-------|
| `--munkel-text` | `#ffffff` | Headlines, message text |
| `--munkel-text-primary` | `rgba(255, 255, 255, 0.96)` | Body text |
| `--munkel-text-secondary` | `rgba(255, 255, 255, 0.65)` | Metadata, captions |
| `--munkel-text-tertiary` | `rgba(255, 255, 255, 0.45)` | Disabled, hint text |

### Channel dots (from `GroupColor.swift`)

The palette deliberately excludes green/orange because those already mean
"online"/"offline" in the menu. Windows uses the same 8-color ordering:

```
blue (#3b82f6), purple (#a855f7), pink (#ec4899),
teal (#14b8a6), yellow (#eab308), indigo (#6366f1),
mint (#10b981), brown (#92400e)
```

Channel colors are assigned by index in the joined list (`getCircleColor`).

### Avatar gradients (from `AvatarView.swift`)

Avatars use a deterministic FNV-1a hash into six gradients:

```
[#f56a6a → #d93069]
[#5ba6fa → #3857eb]
[#66d99e → #1a9376]
[#fab74f → #ea6b2e]
[#bf84fa → #7a3fe0]
[#57d6dc → #2980b8]
```

Initials are the first letter of the first two whitespace-separated words,
uppercased. `Avatar` supports an optional `status` indicator dot (`online`
`#34c759`, `dnd` `#ff9f0a`, `away` `#ff453a`), `imageBase64`, `imageURL`, and
mount-only `avatar-slide-in` + `avatar-pulse-ring` animations on newly arriving
podium messages.

## Typography

- Font stack: `-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`
- Menu title: 15px / 600
- Channel code: 13px / 600 / monospace (`word-word-word-word-NN`, e.g. `amber-cedar-harbor-willow-42`)
- Message body: 14px / 500
- Message meta: 11px / 600 (sender), 11px / 400 (rest)
- Palette query: 22px / 400
- Captions: 11px / 400
- Avatar initials: `size * 0.38` / 700

All text uses `-webkit-font-smoothing: antialiased`.

## Window behaviors

### Menu window

- **Size:** 320px wide, height 520px (scrollable content).
- **Position:** bottom-right of the cursor's current display `workArea` (16px margin),
  so multi-monitor and taskbar placement are respected.
- **Frame:** none; transparent background; `alwaysOnTop: true` (`pop-up-menu`).
- **Style:** rounded 12px frosted popover with 1px hairline border.
- **Interaction:** tray left-click/double-click toggles visibility; right-click
  opens a context menu (`Show Menu`, `Quick send…`, `Check for Updates…`,
  `Quit`, plus dev-only `Inject fake notch messages`). Blur-dismisses via
  `menu-dismiss.ts` (suppressed during active GitHub login or open DevTools).

### Notch widget

- **Compact Size:** `BrowserWindow` is **280px** wide (`NOTCH_WIDTH = 280`);
  content-driven height clamped to **`40–480px`** (`NOTCH_MIN_HEIGHT`–`NOTCH_MAX_HEIGHT`)
  via debounced (`80ms`) `ResizeObserver` → `notch-resize` IPC (±1px tolerance to
  prevent DPI scaling oscillation). `notchHeight` is also stored in React state
  for `ImagePreviewOverlay` gutter sizing.
- **Expanded Preview Size:** When `hover-overlay` or `click-lightbox` is active,
  `setNotchPreviewActive(win, true)` saves `compactBounds`, widens the same
  `BrowserWindow` to `display.workArea`, and enables temporary focus (`Escape` /
  click-out), restoring `compactBounds` and `focusable: false` when closed.
- **Position:** horizontally centered at `display.workArea.y` on the user's
  **Preferred Display** (default primary display; updated live on
  `display-added`, `display-removed`, and `display-metrics-changed`).
- **Frame:** none; transparent background outside the pill.
- **Style:** black translucent pill (`rgba(8, 8, 10, 0.99)`), `blur(20px) saturate(180%)`,
  rounded bottom corners (`20px`), CSS `::before` soft shadow.
- **Lifecycle states:**
  - **FULL** (`0–5s`): single active podium message visible and replyable.
  - **PEEK** (`5–35s`): panel collapses upward so a sliver remains with a white
    30s reverse progress ring.
  - **RETRACTED** (`35s+`): ring disappears; minimal grabber tab remains, showing
    the blue `.notch-unread-dot` (`10×10px`, `#0a84ff`) when `unread && !expanded`.
  - **REOPENED** (hover): panel expands downward to show the rolling 60-second
    `Ephemeral History` list (`8s` hover ceiling when collapsed/retracted).
- **Hit testing:** collapsed states use `setIgnoreMouseEvents(true, { forward: true })`
  (also force-disarming the hover-`"C"` global shortcut); expanded/reply/preview
  states restore mouse interactivity via `syncNotchMouseInteractiveState`.

### Palette window

- **Size:** `640 × 440px`.
- **Position:** centered inside the preferred display's `workArea`.
- **Frame:** none; transparent background.
- **Style:** rounded 16px frosted spotlight.
- **Interaction:** `Ctrl + Shift + M` (default, rebindable) toggles visibility.
  Remembers the last navigated target (`get-last-palette-target` /
  `set-last-palette-target`) and resets `query` on `palette-show`.

### Window shadow flags

All frameless windows set `hasShadow: true` and `thickFrame: true`; visual
shadows are rendered in CSS because transparent frameless Electron windows do
not receive native DWM drop shadows.

## Components

### Menu sections (`MenuWindow.tsx`)

1. **Header & Settings Popover:**
   - **StatusSection:** User avatar with effective presence dot + `Online` /
     `Do Not Disturb` / `Away` buttons (`Away — auto` caption when auto-away).
     Inline `statusError` on failure.
   - **Display name:** Input with focus/dirty guard (`displayNameFocusedRef` /
     `lastSavedNameRef`) so incoming `state-update`s never overwrite in-progress
     edits; Enter/blur commits via `updateProfile`.
   - **Toggles:** `Launch at login` (opt-in, default off), `Show sent messages in notch`
     (default `true`), `Check Automatically` (default `true`), and dev-only
     `Allow in screenshots` (default `false`).
   - **Preferred display:** Custom dark `radiogroup` (`Auto (Primary)` plus
     each connected display from `get-displays`).
   - **Palette hotkey:** Key-combo recorder + reset button (`↺`), showing
     actual OS-confirmed binding or `Not bound — press to record`.
   - **Actions:** `Quick send…`, `Check for Updates…`, `About Munkel`
     (`showAbout()` closes menu and opens native About box), `Quit`.
2. **Relay error banner & Update status:**
   - Dismissible `relay-error-banner` driven by `app-store.tsx` `onRelayError`.
   - `UpdateStatus` banner for `checking`, `available`, `downloading` (`%`),
     `downloaded` (`Install`), `confirm` (`Install now` / `Later`), and `error` (`Retry`).
     Tray icon swaps to `tray-icon-badge-*.png` while `available | downloaded | confirm`.
3. **Channel list (`CircleSection`):**
   - Header: connection dot (`#34c759` / `#ff9f0a`), monospace code, channel color
     dot, Copy code button (`📋` / `✓`), Leave button (`➡️` opening modal
     `LeaveConfirmationDialog` with focus trap & `Escape`).
   - Member avatar stack (`imageBase64`, `imageURL`, `status`, self-filtered via
     `selfMemberId`, formatted via `memberLabel`).
   - `RecipientChipRow` (`role="radiogroup"`, roving `tabIndex`, arrow-key nav):
     globe (`🌐` Everyone) + self-filtered member chips with `avatar`/`avatarURL`/`status`.
   - Composer: attach button (`🖼️`, max 8), `2048`-char clamped input (`Ctrl+V`
     clipboard PNG paste via `saveClipboardImage`), removable attachment chips
     calling `discardClipboardImage` on `×`, send button (`➤`), inline errors.
4. **Join area:**
   - Channel code input (`Your channel`), `🎲` random `word-word-NN` code button
     (`generateWordCode()` via `crypto.getRandomValues`), `Join` button, optional
     `Relay URL` input, and inline `join-error` feedback on rejection.
5. **Quick-send hotkey row** & **GitHubSection:**
   - Six states: `idle`, `requesting`, `awaiting` (displays `userCode`, **Copy**
     button with `Copied` feedback, and `Cancel`), `fetching`, `failed` (`Retry`),
     and `signed-in` (`Sign out`).

### Notch content (`NotchWidget.tsx`)

- **Header:** Avatar + sender name (or `Me → <counterpart>` for own DMs) +
  channel icon (`🔒` direct / `🌐` broadcast) + channel dot + channel name.
- **Own-Message Echo:** Non-silent GUI Menu/Palette sends (`!entry.isOwn || !entry.silent`)
  wake the notch and occupy the podium when no reply/confirmation is active.
  Silent own sends (CLI or inline notch replies) append to 60s history without
  waking the notch or cancelling `"Sent to …"`.
- **Body:**
  - Single-message podium view renders `TickerText` (`1.6s` standstill, `24px/s`
    single scroll, `14px` trailing padding, edge fade only while moving,
    `prefers-reduced-motion` static truncation).
  - Reopened history rows default to single-line collapsed `<p>` with per-row
    chevron (`▸`/`▾`) to expand/collapse.
  - Both `TickerText` and history rows tokenize `http://`/`https://` URLs via
    `url-tokens.ts` into clickable `<a class="message-link">` links that call
    `openExternalUrl` (only when drag `<= 6px` and no text selection, without
    opening inline reply).
- **Images & Quick-Look:**
  - Inline 72 × 72px AVIF thumbnails (`data:image/avif;base64,${img.thumb}`).
  - Unified `fetchFullImage` + `full-image-cache.ts` (`{ data, mime }`) shared
    between eager history preload and click lightbox, pruned at 1 Hz to live 60s
    history.
  - Hovering a thumbnail (`180ms` debounce, instant hand-off) opens
    `ImagePreviewOverlay` (60% dimmed backdrop, native-capped `fittedPreviewSize`
    cleared of `notchHeight` gutter, `pointer-events: none`). Click opens
    `image-lightbox-overlay`. Both render animated `image/gif` when
    `mime === 'image/gif'` and close on `Escape`.
  - Per-thumbnail copy button (`📋`/`✓`) and hover-`"C"` global shortcut
    (prioritizing `hoveredImageID`, then hovered history row, then podium)
    copy full-res image via `copyAvifBase64ToClipboardAsPng(data, mime)` or fall
    back to text.
- **Inline reply:** Click message body (ignoring drag/text selection) or `↩` to
  open; `80ms` focus delay; `🔒`/`🌐` toggle; `2048`-char clamp; `"Sent to <counterpart>"` /
  `"Sent to all"` confirmation chip (`1.5s`). Open reply drafts and manual
  `replyPrivate` toggles are preserved across incoming `notch-message` and
  `notch-update` events (`replyingToRef.current`).
- **History ordering & pruning:** Sorted newest-first by `(min(sentAt, receivedAt), receivedAt)`
  and pruned 60s after `receivedAt`.

### Palette content (`PaletteWindow.tsx`)

- Search input (`Send to… (name or channel)`) + `Everyone in <code>` and
  self-filtered member rows (`memberLabel`, `imageBase64`, `imageURL`, `status`),
  pre-selecting `getLastPaletteTarget()`.
- Compose view: `←` Back button (`clearCompose()`), target `<Avatar>` + label +
  channel code, attach (`🖼️`), `2048`-char clamped input (`Ctrl+V` paste +
  `clampMessageText` fallback), attachment chips calling `discardClipboardImage` on
  `×`, and `➤` send. `Escape` or `onPaletteHide` calls `clearCompose()`.

## Live data wiring

`MenuWindow` and `PaletteWindow` read from `useAppStore()`
(`apps/windows/src/renderer/store/app-store.tsx`), fed by `get-state`,
`state-update`, `github-login-state`, `update-state`, and `relay-error`.
`NotchWidget` uses `useAppStore()` for `sendChat` and `state`, while its rolling
60s history lives in `useNotchLifecycle` fed by `notch-message`, `notch-update`,
`notch-show`, `notch-hide`, and `notch-reopen`.

## Animations

- Notch enter: `translateY(-18px) scaleY(0.92) → translateY(0) scaleY(1)`,
  0.45s ease-out.
- Notch collapse: CSS `transform` only to peek sliver (`20px` offset) and
  retracted sliver (`12px` offset).
- Peek ring: `notch-ring-drain`, 30s linear, white stroke, reverse direction.
- Reduced motion: `prefers-reduced-motion: reduce` disables notch/ticker/ring
  transitions.
- Palette enter: `scale(0.96) → scale(1)`, opacity 0 → 1, 0.2s.
- Frosted field focus: 0.15s box-shadow transition; Spinner: 0.8s linear rotation.

## Capture-Proof Surfaces

All app windows (`menu`, `notch`, `palette`) call `win.setContentProtection(true)`
on creation (`SetWindowDisplayAffinity` `WDA_EXCLUDEFROMCAPTURE` on Windows 10
2004+, `WDA_MONITOR` fallback on older versions). No tooltips are rendered
inside the notch/palette to preserve macOS parity. Dev builds expose an
unspoofable `!app.isPackaged`-gated `Allow in screenshots` toggle.
