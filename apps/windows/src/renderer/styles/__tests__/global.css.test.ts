import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const css = readFileSync(path.join(__dirname, '../global.css'), 'utf8');

describe('global.css recipient dropdown and M3 visual parity rules', () => {
	it('styles .frosted-field with dark surface and readable text color', () => {
		const match = css.match(/\.frosted-field\s*\{([^}]*)\}/);
		expect(match).not.toBeNull();

		const body = match![1];
		expect(body).toMatch(/background(-color)?\s*:\s*(?!transparent)[^;]+;/);
		expect(body).toMatch(/color\s*:\s*[^;]+;/);
	});

	it('sets color-scheme: dark on :root so Chromium themes native popups dark instead of the OS light theme', () => {
		const match = css.match(/:root\s*\{([^}]*)\}/);
		expect(match).not.toBeNull();

		const body = match![1];
		expect(body).toMatch(/color-scheme\s*:\s*dark\s*;/);
	});

	it('defines .notch-unread-dot, .relay-error-banner, and .message-link styles', () => {
		const unreadDot = css.match(/\.notch-unread-dot\s*\{([^}]*)\}/);
		expect(unreadDot).not.toBeNull();
		expect(unreadDot![1]).toMatch(/border-radius\s*:\s*50%/);
		expect(unreadDot![1]).toMatch(/background\s*:\s*#0a84ff/);

		const relayError = css.match(/\.relay-error-banner\s*\{([^}]*)\}/);
		expect(relayError).not.toBeNull();
		expect(relayError![1]).toMatch(/display\s*:\s*flex/);

		const messageLink = css.match(/\.message-link\s*\{([^}]*)\}/);
		expect(messageLink).not.toBeNull();
		expect(messageLink![1]).toMatch(/text-decoration\s*:\s*underline/);
		expect(messageLink![1]).toMatch(/cursor\s*:\s*pointer/);
	});

	it('anchors .leave-dialog-overlay to viewport and unsets clamping on collapsed/expanded history text', () => {
		const leaveOverlay = css.match(/\.leave-dialog-overlay\s*\{([^}]*)\}/);
		expect(leaveOverlay).not.toBeNull();
		expect(leaveOverlay![1]).toMatch(/position\s*:\s*fixed\s*;/);

		const collapsed = css.match(/\.message-text-collapsed\s*\{([^}]*)\}/);
		expect(collapsed).not.toBeNull();
		expect(collapsed![1]).toMatch(/display\s*:\s*block\s*;/);
		expect(collapsed![1]).toMatch(/max-height\s*:\s*none\s*;/);
		expect(collapsed![1]).toMatch(/-webkit-line-clamp\s*:\s*unset\s*;/);

		const expandedHistory = css.match(/\.notch-history-list\s+\.message-text:not\(\.message-text-collapsed\)\s*\{([^}]*)\}/);
		expect(expandedHistory).not.toBeNull();
		expect(expandedHistory![1]).toMatch(/display\s*:\s*block\s*;/);
		expect(expandedHistory![1]).toMatch(/max-height\s*:\s*none\s*;/);
		expect(expandedHistory![1]).toMatch(/-webkit-line-clamp\s*:\s*unset\s*;/);
	});
});
