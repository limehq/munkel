# 0004. Clipboard Temp Ownership and Notch Window Isolation

- **Status:** accepted
- **Date:** 2026-12-08

## Context

Electron's `clipboard.readImage()` cannot be safely exposed directly to renderers that render remote peer content (`notchWindow`), and pasting clipboard images in the Menu or Quick-Send Palette flows through the same `sendImages(paths)` file pipeline as `selectImages`. Writing pasted clipboard PNGs into `%TEMP%\munkel-clipboard-dir-*` introduced two hazards: concurrent `ENOENT` retries in `ClipboardTempDir.reset()` could wipe a newly created private directory and orphan plaintext PNGs from cleanup, and removing an attachment in the UI left the file on disk until quit or the 1-hour startup sweep. Meanwhile, `notchWindow`, `menuWindow`, and `paletteWindow` lacked navigation lockdown (`will-navigate`/`setWindowOpenHandler`) and consistent IPC sender guards.

## Decision

Enforce strict main-process ownership and window-boundary isolation:
1. **Clipboard temp lifecycle (`clipboard-image-save.ts`, `session-handlers.ts`):** `ClipboardTempDir.reset(expectedDir)` resets the active directory pointer only if `dir === expectedDir`, and `session-handlers.ts` tracks created directories via `clipboardTempDir.dirs()` for both post-send cleanup and `will-quit` removal. A new `discard-clipboard-image` IPC channel (menu/palette only) unlinks an attached temp file immediately when the user clicks `×`, authorized strictly by `ownedClipboardTempPaths` membership, naming convention, and `clipboardTempDir.dirs()` containment.
2. **Window isolation & sender guards (`window-security.ts`, `main.ts`, `session-handlers.ts`):** Every `BrowserWindow` denies `setWindowOpenHandler` and blocks `will-navigate` outside its normalized app `getWindowUrl` origin/file path (`URL` / `pathToFileURL`). `notchWindow` is excluded from `SELECT_IMAGES`, `SEND_IMAGES`, `SAVE_CLIPBOARD_IMAGE`, `DISCARD_CLIPBOARD_IMAGE`, and all session/settings mutations; `BLOB_KEY_REGEX` validates every `r2Key` before blob HTTP requests; `open-external-url` validates `http:`/`https:` URLs without credentials, control characters, or UNC paths.

## Considered Options

- **Send raw clipboard PNG bytes over IPC to the renderer and back on send:** Rejected because keeping large base64 buffers in renderer state duplicates memory and diverges from the existing `selectImages` + `imageCodec` pipeline.
- **Rely solely on the 1-hour startup sweep (`sweepClipboardTempFiles`):** Rejected because abandoned attachments stay on disk as plaintext PNGs until exit or next launch.

## Consequences

- `notchWindow` cannot read the OS clipboard, pick arbitrary local files, or trigger main-process filesystem reads/writes even if its renderer were compromised by remote message content.
- `ownedClipboardTempPaths` remains FIFO-capped at `200` entries; any path evicted before quit falls back safely to the 1-hour startup sweep.
