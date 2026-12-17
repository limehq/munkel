# 0005. Phased `v0.18.3` Rich Media and Own-Send Notch Echo

- **Status:** accepted
- **Date:** 2026-12-08

## Context

Bringing `apps/windows` to `limehq/munkel` `v0.18.3` parity raised two cross-cutting design questions:
1. **Own-send notch behavior:** `v0.18.3` (`limehq/munkel#178`, `limehq/munkel#248`) always shows own broadcasts and direct messages in the sender's notch (`Me → <recipient>`), whereas Windows previously gated echoes behind a dev-only `devEchoBroadcasts` flag (`false` in release) and discarded own broadcasts in `useNotchLifecycle.ts`.
2. **Rich media & outbound fetches:** `v0.18.3` includes clickable URLs (`limehq/munkel#121`), animated GIF playback (`limehq/munkel#124`), Open Graph link preview cards (`limehq/munkel#123`/`limehq/munkel#155`), lone image-URL auto-fetch (`limehq/munkel#120`), multi-frame GIF encoding (`limehq/munkel#124`), and notch inline reply image attach. Naively adding unguarded outbound fetches or clipboard/file-picker access to `notchWindow` introduces SSRF/DNS-rebinding, IP disclosure (`PRIVACY.md`), RAM-exhaustion, and renderer-privilege regressions.

## Decision

Adopt a phased `v0.18.3` parity split across M1–M3 and Wave 2:
1. **Unified own-send echo (`M3`):** Remove `devEchoBroadcasts` and route all own sends through `GroupSession` (`SendSource = 'gui' | 'notch-reply' | 'cli'`). GUI Menu/Palette sends wake the notch by default (governed by `"Show sent messages in notch"`, default `true`), while CLI sends and inline notch replies append silently (`silent: true`) to history without stealing the podium or cancelling the `"Sent to …"` confirmation chip.
2. **Low-risk rich media shipped now:** Render clickable `http://`/`https://` links in `TickerText` and history rows via pure zero-dep `url-tokens.ts` + guarded `open-external-url` IPC (`shell.openExternal` after `window-security.ts` lockdown), and preserve/render incoming `image/gif` MIME payloads in `NotchWidget`, `ImagePreviewOverlay`, and `copyAvifBase64ToClipboardAsPng` while keeping thumbnails `image/avif`.
3. **High-risk items deferred to Wave 2:** Defer Link Preview scraping (`limehq/munkel#123`/`limehq/munkel#155`), Lone Image-URL Auto-Fetch (`limehq/munkel#120`), Raw GIF Sending (`limehq/munkel#124` — needs bounded frame/RAM decode), and Notch Reply Clipboard/File Attach (requires preserving `notchWindow` isolation per ADR-0004).

## Considered Options

- **Ship all `v0.18.3` rich-media features in one pass:** Rejected because main-process Open Graph / image-URL fetching leaks viewer IP addresses and requires DNS-rebinding SSRF defenses, and exposing `selectImages`/`saveClipboardImage` to `notchWindow` breaks ADR-0004's isolation boundary.
- **Default `"Show sent messages in notch"` to `false`:** Rejected because `v0.18.3` expects GUI sends to confirm in the notch out of the box, while keeping an explicit one-click opt-out toggle in Settings.

## Consequences

- Windows matches `v0.18.3` day-to-day UX for GUI own-send visibility, clickable URLs, and receiving animated GIFs from macOS peers without weakening security or privacy guarantees.
- Switching the default of `showOwnNotchMessages` from `true` to `false` remains a single-constant change in `identity-store.ts`.
- Wave 2 items remain tracked as follow-up work with clear security prerequisites.
