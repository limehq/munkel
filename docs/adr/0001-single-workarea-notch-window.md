# 0001. Single `workArea` Notch Window with Display Fallback

- **Status:** accepted
- **Date:** 2026-12-08

## Context

On macOS, the notch panel and its hover Quick-Look overlay (`ImagePreviewOverlay`) span `screen.frame` using AppKit hit-testing and a child/sibling window layer under the menu bar. On Windows, Electron `transparent: true` frameless windows do not share capture-exclusion (`WDA_EXCLUDEFROMCAPTURE`) or focus state across separate `BrowserWindow`s cleanly, and using raw `display.bounds` instead of `display.workArea` causes a widened overlay to cover the Windows taskbar (including top-positioned taskbars).

## Decision

Keep the Windows notch as a single `BrowserWindow` (`notchWindow`) anchored to `display.workArea` (`x`, `y`, `width`, `height`) rather than `display.bounds` or a second overlay `BrowserWindow`. In compact mode it stays `280px` wide and `40–480px` tall; when `ImagePreviewOverlay` or the click lightbox activates, `setNotchPreviewActive(win, true)` saves `compactBounds`, widens the same window to `display.workArea`, and temporarily enables focus (`setFocusable(true); win.focus()`) so `Escape` and click-out events work reliably, then restores `compactBounds` and `setFocusable(false)` on close. Multi-monitor placement resolves `preferredDisplayId` (numeric Electron `Display.id`) via `screen.getAllDisplays()`, falls back to `screen.getPrimaryDisplay()` if disconnected, and repositions both `compactBounds` and widened bounds on `display-added`, `display-removed`, and `display-metrics-changed`.

## Considered Options

- **Dual `BrowserWindow`s (compact notch + separate fullscreen overlay):** Rejected because two always-on-top transparent windows split `setContentProtection(true)` synchronization, mouse-forwarding coordination, and OS focus restoration.
- **Raw `display.bounds` (`y = 0`):** Rejected because top or side Windows taskbars occlude the compact notch at `y = 0` and a widened overlay covers the taskbar.

## Consequences

- `notch-window.ts` and `notch-interactive-state.ts` share `previewActive` state, reset whenever `createNotchWindow()` recreates the window.
- Electron `Display.id` values are numeric and OS-assigned (less stable across driver resets than macOS `NSScreen` UUIDs), so missing IDs fall back gracefully to the primary display without erroring.
- Focus is intentionally borrowed only during active reply or active image preview; outside those states the window remains `focusable: false` and click-through when collapsed.
