import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { AppProvider } from '../../store/app-store';
import NotchWidget, { RESIZE_REPORT_DEBOUNCE_MS } from '../NotchWidget';
import type { NotchMessage } from '../../../shared/types';
import { PREVIEW_DEBOUNCE_MS } from '../../lib/image-preview-state';
import { FakeTimers } from '../../../test-support/fake-timers';
import { NOTCH_HISTORY_MS, NOTCH_RETRACT_AT_MS } from '../../lib/notch-phase';
import {
	clearFullImageCache,
	fullImageCacheHas,
	setFullImageCacheEntry,
} from '../../lib/full-image-cache';

// Minimal electronAPI surface NotchWidget (and the useNotchLifecycle hook it
// drives) touches. Kept separate from MenuWindow's mock so this file states
// its own dependency surface explicitly.
function createMockElectronApi() {
	let notchMessageCb: ((data: NotchMessage) => void) | null = null;
	let notchUpdateCb: ((data: { isDirect: boolean }) => void) | null = null;
	let notchHideCbs: Array<() => void> = [];
	let copyHoveredCb: (() => void) | null = null;
	let copyHoveredRemoved = false;

	return {
		getState: () => Promise.resolve({ identity: null, circles: [] }),
		notchResize: (_contentHeight: number) => Promise.resolve(),
		notchSetInteractive: (_interactive: boolean) => Promise.resolve(),
		notchSetHoverCopyActive: (_active: boolean) => Promise.resolve(true),
		notchSetPreviewActive: (_active: boolean) => Promise.resolve(),
		fetchFullImage: (_code: string, _r2Key: string) =>
			Promise.resolve({ ok: false as const, error: 'not available in test' }),
		notchEmpty: () => Promise.resolve(),
		beginNotchReply: () => Promise.resolve(),
		endNotchReply: () => Promise.resolve(),
		openExternalUrl: (_url: string) => Promise.resolve({ ok: true }),
		getShowOwnMessages: () => Promise.resolve(true),
		setShowOwnMessages: (_enabled: boolean) => Promise.resolve(),
		getDisplays: () => Promise.resolve([]),
		getPreferredDisplay: () => Promise.resolve(null),
		setPreferredDisplay: (_displayId: number | null) => Promise.resolve(),
		showAbout: () => Promise.resolve(),
		discardClipboardImage: (_filePath: string) => Promise.resolve(),
		sendChat: (_code: string, _text: string, _to?: string) => Promise.resolve({ ok: true }),
		onNotchMessage: (cb: (data: NotchMessage) => void) => {
			notchMessageCb = cb;
			return () => {
				notchMessageCb = null;
			};
		},
		onNotchUpdate: (cb: (data: { isDirect: boolean }) => void) => {
			notchUpdateCb = cb;
			return () => {
				notchUpdateCb = null;
			};
		},
		onNotchShow: (_cb: unknown) => () => {},
		onNotchHide: (cb: () => void) => {
			notchHideCbs.push(cb);
			return () => {
				notchHideCbs = notchHideCbs.filter((existing) => existing !== cb);
			};
		},
		onNotchReopen: (_cb: unknown) => () => {},
		onNotchCopyHovered: (cb: () => void) => {
			copyHoveredCb = cb;
			copyHoveredRemoved = false;
			return () => {
				copyHoveredCb = null;
				copyHoveredRemoved = true;
			};
		},
		onStateUpdate: (_cb: unknown) => () => {},
		onGitHubLoginState: (_cb: unknown) => () => {},
		onUpdateState: (_cb: unknown) => () => {},
		onRelayError: (_cb: unknown) => () => {},
		onPaletteShow: (_cb: unknown) => () => {},
		onPaletteHide: (_cb: unknown) => () => {},

		simulateNotchMessage: (message: NotchMessage) => notchMessageCb?.(message),
		simulateNotchUpdate: (data: { isDirect: boolean }) => notchUpdateCb?.(data),
		simulateNotchHide: () => notchHideCbs.forEach((cb) => cb()),
		triggerCopyHovered: () => copyHoveredCb?.(),
		isCopyHoveredRemoved: () => copyHoveredRemoved,
	};
}

/** Fake ResizeObserver: records observe/disconnect calls and lets a test
 * fire the resize callback on demand instead of depending on a real layout
 * engine (react-test-renderer has none). */
class FakeResizeObserver {
	static instances: FakeResizeObserver[] = [];
	observed: unknown[] = [];
	disconnected = false;
	private readonly callback: () => void;

	constructor(callback: () => void) {
		this.callback = callback;
		FakeResizeObserver.instances.push(this);
	}

	observe(target: unknown) {
		this.observed.push(target);
	}

	disconnect() {
		this.disconnected = true;
	}

	fire() {
		this.callback();
	}
}

describe('NotchWidget resize reporting (P1.3 / WIN-NOTCH-004)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		FakeResizeObserver.instances = [];
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
				{ createNodeMock: () => ({ offsetHeight: 123 }) },
			);
			await Promise.resolve();
		});
		return root!;
	}

	it('reports the initial widget offsetHeight via notchResize on mount', async () => {
		const calls: number[] = [];
		electronApi.notchResize = (h: number) => {
			calls.push(h);
			return Promise.resolve();
		};

		const root = await renderWidget();

		expect(calls).toContain(123);

		await act(async () => {
			root.unmount();
		});
	});

	/** Debounce window for ResizeObserver-driven notchResize reports. */
	const WITHIN_DEBOUNCE_MS = Math.floor(RESIZE_REPORT_DEBOUNCE_MS / 4);

	it('observes the widget element exactly once and re-reports height (debounced) when the observer fires', async () => {
		const calls: number[] = [];
		electronApi.notchResize = (h: number) => {
			calls.push(h);
			return Promise.resolve();
		};

		const root = await renderWidget();
		expect(FakeResizeObserver.instances.length).toBe(1);
		const observer = FakeResizeObserver.instances[0];
		expect(observer.observed.length).toBe(1);

		const callsBeforeFire = calls.length;
		await act(async () => {
			observer.fire();
		});
		// The report is debounced (~80ms), so it must not fire synchronously.
		expect(calls.length).toBe(callsBeforeFire);

		await act(async () => {
			timers.advance(RESIZE_REPORT_DEBOUNCE_MS);
		});

		expect(calls.length).toBeGreaterThan(callsBeforeFire);

		await act(async () => {
			root.unmount();
		});
	});

	it('debounces rapid successive observer fires into a single notchResize call', async () => {
		const calls: number[] = [];
		electronApi.notchResize = (h: number) => {
			calls.push(h);
			return Promise.resolve();
		};

		const root = await renderWidget();
		const observer = FakeResizeObserver.instances[0];
		const callsAfterMount = calls.length;

		// Simulate an oscillating resize (e.g. from display-scaling rounding
		// mismatches) firing several times in quick succession — well within
		// the 80ms debounce window of each other.
		await act(async () => {
			observer.fire();
			timers.advance(WITHIN_DEBOUNCE_MS);
			observer.fire();
			timers.advance(WITHIN_DEBOUNCE_MS);
			observer.fire();
		});
		expect(calls.length).toBe(callsAfterMount);

		await act(async () => {
			timers.advance(RESIZE_REPORT_DEBOUNCE_MS);
		});

		expect(calls.length).toBe(callsAfterMount + 1);

		await act(async () => {
			root.unmount();
		});
	});

	it('disconnects the ResizeObserver on unmount so it does not keep reporting after teardown', async () => {
		const root = await renderWidget();
		const observer = FakeResizeObserver.instances[0];
		expect(observer.disconnected).toBe(false);

		await act(async () => {
			root.unmount();
		});

		expect(observer.disconnected).toBe(true);
	});

	it('does not throw and skips resize reporting when ResizeObserver is unavailable (older/odd runtimes)', async () => {
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		const calls: number[] = [];
		electronApi.notchResize = (h: number) => {
			calls.push(h);
			return Promise.resolve();
		};

		const root = await renderWidget();
		expect(calls.length).toBe(0);

		// Unmount explicitly — an unmounted-but-still-mounted react-test-renderer
		// instance left dangling here previously leaked into later describe
		// blocks in this file (its effects/timers firing outside any `act()`
		// once a later test's `act()` flushed the microtask queue), producing a
		// spurious "not wrapped in act(...)" warning attributed to NotchWidget.
		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget hover-"C" copy (Plan 12 P3.2)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let clipboardCalls: string[];
	let originalResizeObserver: unknown;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		electronApi = createMockElectronApi();
		clipboardCalls = [];
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: {
				writeText: (text: string) => {
					clipboardCalls.push(text);
					return Promise.resolve();
				},
			},
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function widgetNode(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'data-testid': 'notch-widget' });
	}

	it('copies the newest message when "C" fires while hovered and no row is hovered specifically', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'newest text' }));
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});

		await act(async () => {
			electronApi.triggerCopyHovered();
		});

		expect(clipboardCalls).toEqual(['newest text']);

		await act(async () => {
			root.unmount();
		});
	});

	it('does not copy when "C" fires without the notch being hovered', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'unhovered text' }));
		});

		// No onMouseEnter — the widget is never hovered.
		await act(async () => {
			electronApi.triggerCopyHovered();
		});

		expect(clipboardCalls).toEqual([]);

		await act(async () => {
			root.unmount();
		});
	});

	it('does not copy when the reply field is open, even while hovered', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'replying text' }));
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});

		const replyButton = root.root.findByProps({ 'aria-label': 'Reply' });
		await act(async () => {
			replyButton.props.onClick({ stopPropagation: () => {} });
		});

		await act(async () => {
			electronApi.triggerCopyHovered();
		});

		expect(clipboardCalls).toEqual([]);

		await act(async () => {
			root.unmount();
		});
	});

	it('disarms the hover-copy shortcut and removes the listener on unmount', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});

		let lastActive: boolean | undefined;
		electronApi.notchSetHoverCopyActive = (active: boolean) => {
			lastActive = active;
			return Promise.resolve(true);
		};

		await act(async () => {
			widgetNode(root).props.onMouseLeave();
		});
		expect(lastActive).toBe(false);

		expect(electronApi.isCopyHoveredRemoved()).toBe(false);

		await act(async () => {
			root.unmount();
		});

		expect(electronApi.isCopyHoveredRemoved()).toBe(true);
	});

	it('resets hover state when the main process hides the notch (no mouseleave will arrive)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'hidden text' }));
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});

		const sent: boolean[] = [];
		electronApi.notchSetHoverCopyActive = (active: boolean) => {
			sent.push(active);
			return Promise.resolve(true);
		};

		await act(async () => {
			electronApi.simulateNotchHide();
		});

		// The hide reset hover state → the arm effect requested disarm.
		expect(sent).toContain(false);

		// And a stray "C" trigger after the hide copies nothing.
		await act(async () => {
			electronApi.triggerCopyHovered();
		});
		expect(clipboardCalls).toEqual([]);

		await act(async () => {
			root.unmount();
		});
	});

	it('latches the feature off when arming fails (register returns false) and stops sending IPC', async () => {
		const sent: boolean[] = [];
		electronApi.notchSetHoverCopyActive = (active: boolean) => {
			sent.push(active);
			// Simulate OS shortcut registration failure on every arm attempt.
			return Promise.resolve(!active);
		};

		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		const armAttempts = sent.filter((value) => value).length;
		expect(armAttempts).toBe(1); // one failed arm attempt

		// Further hover cycles must not retry — the feature is latched off.
		await act(async () => {
			widgetNode(root).props.onMouseLeave();
		});
		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		await act(async () => {
			widgetNode(root).props.onMouseMove?.();
		});

		expect(sent.filter((value) => value).length).toBe(armAttempts);

		await act(async () => {
			root.unmount();
		});
	});

	it('sends a throttled mousemove activity ping while hovered (keeps the main idle timer alive)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});

		const sent: boolean[] = [];
		electronApi.notchSetHoverCopyActive = (active: boolean) => {
			sent.push(active);
			return Promise.resolve(true);
		};

		// First movement after mount always pings (lastPing starts at 0);
		// an immediate second movement is inside the 1s throttle window.
		await act(async () => {
			widgetNode(root).props.onMouseMove();
		});
		await act(async () => {
			widgetNode(root).props.onMouseMove();
		});

		expect(sent).toEqual([true]);

		await act(async () => {
			root.unmount();
		});
	});

	it('does not send activity pings while the reply field is open', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});

		const replyButton = root.root.findByProps({ 'aria-label': 'Reply' });
		await act(async () => {
			replyButton.props.onClick({ stopPropagation: () => {} });
		});

		const sent: boolean[] = [];
		electronApi.notchSetHoverCopyActive = (active: boolean) => {
			sent.push(active);
			return Promise.resolve(true);
		};

		await act(async () => {
			widgetNode(root).props.onMouseMove();
		});

		expect(sent).toEqual([]);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget avatar pulse wiring (Plan 12 P3 follow-up)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function widgetNode(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'data-testid': 'notch-widget' });
	}

	function avatarClassNames(root: ReturnType<typeof create>) {
		return root.root
			.findAllByProps({})
			.filter((node) => typeof node.props.className === 'string' && node.props.className.startsWith('avatar'))
			.map((node) => node.props.className);
	}

	it('pulses the avatar on the full-view render of a freshly arrived message', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		expect(avatarClassNames(root)).toContain('avatar avatar-pulse');

		await act(async () => {
			root.unmount();
		});
	});

	it('does not pulse history rows when the notch is reopened via hover', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'first' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'second (now newest)' }));
		});

		// Reopen via the hover target so the history-list branch renders,
		// which never passes `pulse` to any row — including the (no longer
		// freshly-mounting) former-newest message.
		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		const hoverTarget = root.root.findByProps({ className: 'notch-hover-target' });
		await act(async () => {
			hoverTarget.props.onMouseEnter();
		});

		expect(avatarClassNames(root)).not.toContain('avatar avatar-pulse');
		expect(avatarClassNames(root).length).toBeGreaterThan(0);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget history expand/collapse (Plan 12 P3.6)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'A rather long message that should overflow a single collapsed line of text easily',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: {
				writeText: (_text: string) => Promise.resolve(),
			},
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function widgetNode(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'data-testid': 'notch-widget' });
	}

	async function reopenHistory(root: ReturnType<typeof create>) {
		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		const hoverTarget = root.root.findByProps({ className: 'notch-hover-target' });
		await act(async () => {
			hoverTarget.props.onMouseEnter();
		});
	}

	// Entries get a real crypto.randomUUID() id, so tests locate a row by its
	// message text (unique per test message) rather than a literal id.
	function entryByText(root: ReturnType<typeof create>, text: string) {
		const candidates = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-'),
		);
		const match = candidates.find((entry) =>
			entry.findAllByType('p').some((p) => p.props.children === text),
		);
		if (!match) throw new Error(`no history entry found for text: ${text}`);
		return match;
	}

	function chevronOf(entry: ReturnType<typeof entryByText>) {
		return entry.findByProps({ className: 'icon-button history-expand-button' });
	}

	function messageTextOf(entry: ReturnType<typeof entryByText>) {
		return entry.findByType('p');
	}

	it('renders reopened history rows collapsed (ellipsis) by default', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'first message' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'second message' }));
		});

		await reopenHistory(root);

		expect(messageTextOf(entryByText(root, 'first message')).props.className).toBe(
			'message-text message-text-collapsed',
		);
		expect(messageTextOf(entryByText(root, 'second message')).props.className).toBe(
			'message-text message-text-collapsed',
		);

		await act(async () => {
			root.unmount();
		});
	});

	it('expands a row on chevron click and collapses again on a second click, without affecting other rows', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'first message' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'second message' }));
		});
		await reopenHistory(root);

		const entry = entryByText(root, 'second message');
		const chevron = chevronOf(entry);
		expect(chevron.props['aria-expanded']).toBe(false);

		await act(async () => {
			chevron.props.onClick({ stopPropagation: () => {} });
		});
		expect(messageTextOf(entryByText(root, 'second message')).props.className).toBe('message-text');
		expect(chevronOf(entryByText(root, 'second message')).props['aria-expanded']).toBe(true);

		// The other row must stay collapsed.
		expect(messageTextOf(entryByText(root, 'first message')).props.className).toBe(
			'message-text message-text-collapsed',
		);

		await act(async () => {
			chevronOf(entryByText(root, 'second message')).props.onClick({ stopPropagation: () => {} });
		});
		expect(messageTextOf(entryByText(root, 'second message')).props.className).toBe(
			'message-text message-text-collapsed',
		);

		await act(async () => {
			root.unmount();
		});
	});

	it('clicking the chevron does not open the reply field (click-to-reply on the row is unaffected)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'reply-target message' }));
		});
		await reopenHistory(root);

		const entry = entryByText(root, 'reply-target message');
		const chevron = chevronOf(entry);

		let propagated = true;
		await act(async () => {
			chevron.props.onClick({
				stopPropagation: () => {
					propagated = false;
				},
			});
		});
		expect(propagated).toBe(false);
		expect(entryByText(root, 'reply-target message').findAllByProps({ className: 'reply-field' }).length).toBe(0);

		await act(async () => {
			root.unmount();
		});
	});

	it('clicking the message body still opens the reply field (existing click-to-reply is preserved)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'reply-target message' }));
		});
		await reopenHistory(root);

		const entry = entryByText(root, 'reply-target message');
		const body = entry.findByProps({ className: 'message-body' });

		(globalThis as unknown as { window: { getSelection: () => unknown } }).window.getSelection = () => null;

		await act(async () => {
			body.props.onClick({ clientX: 0, clientY: 0, currentTarget: { contains: () => false } });
		});

		expect(
			entryByText(root, 'reply-target message').findAllByProps({ className: 'reply-field' }).length,
		).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});

	it("per-row copy button copies that row's text", async () => {
		const root = await renderWidget();
		const calls: string[] = [];
		(globalThis as unknown as { navigator: { clipboard: { writeText: (t: string) => Promise<void> } } }).navigator = {
			clipboard: {
				writeText: (text: string) => {
					calls.push(text);
					return Promise.resolve();
				},
			},
		};
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'first message' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'second message' }));
		});
		await reopenHistory(root);

		const entry = entryByText(root, 'first message');
		const copyButton = entry.findByProps({ className: 'icon-button copy-button' });

		await act(async () => {
			copyButton.props.onClick({ stopPropagation: () => {} });
		});

		expect(calls).toEqual(['first message']);

		await act(async () => {
			root.unmount();
		});
	});

	it('resets expanded rows to collapsed the next time the notch is reopened after a hide', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'first message' }));
		});
		await reopenHistory(root);

		const chevron = chevronOf(entryByText(root, 'first message'));
		await act(async () => {
			chevron.props.onClick({ stopPropagation: () => {} });
		});
		expect(messageTextOf(entryByText(root, 'first message')).props.className).toBe('message-text');

		await act(async () => {
			electronApi.simulateNotchHide();
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'new message after reopen' }));
		});
		await reopenHistory(root);

		expect(messageTextOf(entryByText(root, 'new message after reopen')).props.className).toBe(
			'message-text message-text-collapsed',
		);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget history expand resize reporting (Iteration-8 review follow-up)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		FakeResizeObserver.instances = [];
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	function widgetNode(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'data-testid': 'notch-widget' });
	}

	async function reopenHistory(root: ReturnType<typeof create>) {
		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		const hoverTarget = root.root.findByProps({ className: 'notch-hover-target' });
		await act(async () => {
			hoverTarget.props.onMouseEnter();
		});
	}

	function entryByText(root: ReturnType<typeof create>, text: string) {
		const candidates = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-'),
		);
		const match = candidates.find((entry) => entry.findAllByType('p').some((p) => p.props.children === text));
		if (!match) throw new Error(`no history entry found for text: ${text}`);
		return match;
	}

	function chevronOf(entry: ReturnType<typeof entryByText>) {
		return entry.findByProps({ className: 'icon-button history-expand-button' });
	}

	it('reports a larger height via notchResize when a history row is expanded, coherent with the CSS resize-on-expand path', async () => {
		const nodeMock = { offsetHeight: 150 };
		const calls: number[] = [];
		electronApi.notchResize = (h: number) => {
			calls.push(h);
			return Promise.resolve();
		};

		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
				{ createNodeMock: () => nodeMock },
			);
			await Promise.resolve();
		});

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'expand-resize message' }));
		});
		await reopenHistory(root!);
		await act(async () => {
			timers.advance(RESIZE_REPORT_DEBOUNCE_MS);
		});
		const callsBeforeExpand = calls.length;

		// A real browser's ResizeObserver fires automatically once expanding
		// the row grows `.notch-widget`'s layout height; react-test-renderer
		// has no layout engine, so this test mutates the mocked offsetHeight
		// and re-fires the observer itself to exercise the same debounced
		// report → notchResize plumbing the real observer would trigger.
		const chevron = chevronOf(entryByText(root!, 'expand-resize message'));
		await act(async () => {
			chevron.props.onClick({ stopPropagation: () => {} });
		});
		nodeMock.offsetHeight = 340;
		// The `.notch-widget` resize observer is the only one still attached at
		// this point: TickerText (rendered for the single-message full view)
		// registers its OWN observer too, but that one was disconnected when the
		// notch reopened into the history-list branch, so target the live one
		// rather than `instances.at(-1)` (which would be the stale ticker one).
		const observer = FakeResizeObserver.instances.find((o) => !o.disconnected)!;
		await act(async () => {
			observer.fire();
			timers.advance(RESIZE_REPORT_DEBOUNCE_MS);
		});

		expect(calls.length).toBeGreaterThan(callsBeforeExpand);
		expect(calls.at(-1)).toBe(340);
		expect(calls.at(-1)!).toBeGreaterThan(150);
		// Clamp-boundary behavior for heights at/above NOTCH_MAX_HEIGHT (480)
		// is main-process responsibility, already covered by
		// notch-window.test.ts's clampNotchHeight tests (`clampNotchHeight`
		// clamping 10_000 → NOTCH_MAX_HEIGHT, and exact-boundary handling) —
		// the renderer here only ever reports the raw rendered height, which
		// is what `.notch-content`'s new max-height/overflow-y CSS rule
		// (global.css) relies on to scroll internally once the window has
		// grown to that clamp.

		await act(async () => {
			root!.unmount();
		});
	});
});

describe('NotchWidget history pruning & pulse-across-phase (Iteration-8 review follow-up)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date(Date.now()).toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: (_text: string) => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function widgetNode(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'data-testid': 'notch-widget' });
	}

	async function reopenHistory(root: ReturnType<typeof create>) {
		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		const hoverTarget = root.root.findByProps({ className: 'notch-hover-target' });
		await act(async () => {
			hoverTarget.props.onMouseEnter();
		});
	}

	function entryByText(root: ReturnType<typeof create>, text: string) {
		const candidates = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-'),
		);
		const match = candidates.find((entry) => entry.findAllByType('p').some((p) => p.props.children === text));
		if (!match) throw new Error(`no history entry found for text: ${text}`);
		return match;
	}

	function chevronOf(entry: ReturnType<typeof entryByText>) {
		return entry.findByProps({ className: 'icon-button history-expand-button' });
	}

	function messageTextOf(entry: ReturnType<typeof entryByText>) {
		return entry.findByType('p');
	}

	function avatarClassNames(root: ReturnType<typeof create>) {
		return root.root
			.findAllByProps({})
			.filter((node) => typeof node.props.className === 'string' && node.props.className.startsWith('avatar'))
			.map((node) => node.props.className);
	}

	it('prunes expanded-row ids for entries that age out of the 60s history window while the notch stays visible (not just on hide)', async () => {
		const root = await renderWidget();

		// 'expire message' is created already close to the 60s history
		// boundary so the next 1s prune tick (useNotchLifecycle's
		// PRUNE_INTERVAL_MS) drops it while the notch remains reopened —
		// this test never calls simulateNotchHide(), unlike the existing
		// "resets ... after a hide" test above.
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({ text: 'expire message', receivedAt: new Date(Date.now() - 59_700).toISOString() }),
			);
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'keep message' }));
		});

		await reopenHistory(root);

		await act(async () => {
			chevronOf(entryByText(root, 'expire message')).props.onClick({ stopPropagation: () => {} });
		});
		await act(async () => {
			chevronOf(entryByText(root, 'keep message')).props.onClick({ stopPropagation: () => {} });
		});
		expect(messageTextOf(entryByText(root, 'expire message')).props.className).toBe('message-text');
		expect(messageTextOf(entryByText(root, 'keep message')).props.className).toBe('message-text');

		// Advance past the prune interval so 'expire message' (already ~59.7s
		// old) crosses the 60s window and is dropped from `history` while
		// still hovered/reopened.
		await act(async () => {
			timers.advance(1_000);
		});

		expect(() => entryByText(root, 'expire message')).toThrow();
		// The still-valid row must keep its expanded state — proving the
		// prune effect selectively removes only the expired id from the Set,
		// rather than resetting it wholesale (that blanket-reset path is
		// covered separately by the existing on-hide test).
		expect(messageTextOf(entryByText(root, 'keep message')).props.className).toBe('message-text');

		await act(async () => {
			root.unmount();
		});
	});

	it('does not re-pulse the avatar on a FULL→PEEK phase transition of the same visible message', async () => {
		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});
		expect(avatarClassNames(root)).toContain('avatar avatar-pulse');

		// Keep a reply open on the newest message so the full-view render
		// branch (and its mounted Avatar) survives the phase decaying past
		// 'full' instead of unmounting — see renderMessageRow's branch
		// condition (`phase === 'full' || replyingTo === newest.id`).
		const replyButton = root.root.findByProps({ 'aria-label': 'Reply' });
		await act(async () => {
			replyButton.props.onClick({ stopPropagation: () => {} });
		});

		// Let the one-time pulse duration (900ms) elapse naturally first.
		await act(async () => {
			timers.advance(950);
		});
		expect(avatarClassNames(root)).not.toContain('avatar avatar-pulse');

		// Cross the FULL→PEEK boundary (NOTCH_FULL_MS = 5000ms) with the same
		// message still mounted. If the phase transition had remounted the
		// Avatar instead of reusing the same instance, its mount-only pulse
		// state would restart and 'avatar-pulse' would reappear here.
		await act(async () => {
			timers.advance(4_100);
		});
		expect(avatarClassNames(root)).not.toContain('avatar avatar-pulse');

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget reply character limit (2048, Plan 12)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			senderMemberId: 'alice-id',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date(Date.now()).toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: (_text: string) => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	async function openReplyForNewest(root: ReturnType<typeof create>) {
		const replyButton = root.root.findByProps({ 'aria-label': 'Reply' });
		await act(async () => {
			replyButton.props.onClick({ stopPropagation: () => {} });
		});
	}

	function replyInput(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'frosted-field' });
	}

	it('sets maxLength=2048 on the reply input', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});
		await openReplyForNewest(root);

		expect(replyInput(root).props.maxLength).toBe(2048);

		await act(async () => {
			root.unmount();
		});
	});

	it('clamps typed/pasted reply text over 2048 characters to exactly 2048', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});
		await openReplyForNewest(root);

		const overLong = 'x'.repeat(3000);
		await act(async () => {
			replyInput(root).props.onChange({ target: { value: overLong } });
		});

		expect(replyInput(root).props.value.length).toBe(2048);
		expect(replyInput(root).props.value).toBe('x'.repeat(2048));

		await act(async () => {
			root.unmount();
		});
	});

	it('allows a reply of exactly 2048 characters unmodified', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});
		await openReplyForNewest(root);

		const exact = 'y'.repeat(2048);
		await act(async () => {
			replyInput(root).props.onChange({ target: { value: exact } });
		});

		expect(replyInput(root).props.value).toBe(exact);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget "Sent to …" reply confirmation (Plan 12)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			senderMemberId: 'alice-id',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date(Date.now()).toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: (_text: string) => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	async function openReplyForNewest(root: ReturnType<typeof create>) {
		const replyButton = root.root.findByProps({ 'aria-label': 'Reply' });
		await act(async () => {
			replyButton.props.onClick({ stopPropagation: () => {} });
		});
	}

	function replyInput(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'frosted-field' });
	}

	function sendButton(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'aria-label': 'Send' });
	}

	function findSentConfirmation(root: ReturnType<typeof create>) {
		const matches = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('sent-confirmation-'),
		);
		return matches[0];
	}

	it('shows a "Sent to all" confirmation chip after a successful broadcast reply, replacing the reply field', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false }));
		});
		await openReplyForNewest(root);

		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'hi everyone' } });
		});
		await act(async () => {
			sendButton(root).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});

		const chip = findSentConfirmation(root);
		expect(chip).toBeDefined();
		expect(chip!.props.children).toEqual([expect.anything(), 'Sent to all']);
		expect(chip!.props.role).toBe('status');
		expect(chip!.props['aria-live']).toBe('polite');
		// The reply field itself is gone while the chip is shown.
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(0);

		await act(async () => {
			root.unmount();
		});
	});

	it('shows a "Sent to <sender>" confirmation chip after a successful private reply', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: true, sender: 'Alice' }));
		});
		await openReplyForNewest(root);

		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'just for you' } });
		});
		await act(async () => {
			sendButton(root).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});

		const chip = findSentConfirmation(root);
		expect(chip).toBeDefined();
		expect(chip!.props.children).toEqual([expect.anything(), 'Sent to Alice']);

		await act(async () => {
			root.unmount();
		});
	});

	it('auto-dismisses the confirmation chip and closes the reply field after the dwell time', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false }));
		});
		await openReplyForNewest(root);

		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'hi everyone' } });
		});
		await act(async () => {
			sendButton(root).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(findSentConfirmation(root)).toBeDefined();

		await act(async () => {
			timers.advance(1_600);
		});

		expect(findSentConfirmation(root)).toBeUndefined();
		// The reply field did not reappear either — the reply is fully closed.
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(0);

		await act(async () => {
			root.unmount();
		});
	});

	it('does not show a confirmation chip when the send fails, and keeps the reply field open with the error', async () => {
		const root = await renderWidget();
		electronApi.sendChat = (_code: string, _text: string, _to?: string) =>
			Promise.resolve({ ok: false, error: 'Channel offline — reply not sent.' });
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false }));
		});
		await openReplyForNewest(root);

		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'hi everyone' } });
		});
		await act(async () => {
			sendButton(root).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(findSentConfirmation(root)).toBeUndefined();
		// The reply field is still there (not replaced by a chip).
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(1);
		expect(root.root.findByProps({ className: 'reply-error' })).toBeDefined();

		await act(async () => {
			root.unmount();
		});
	});

	it('keeps the reply draft text when an incoming message arrives while replying', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'first' }));
		});
		await openReplyForNewest(root);
		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'half written' } });
		});

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'second' }));
		});

		expect(replyInput(root).props.value).toBe('half written');

		await act(async () => {
			root.unmount();
		});
	});

	it('keeps the reply mode while replying when an incoming private message arrives', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'broadcast', isDirect: false }));
		});
		await openReplyForNewest(root);
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'private', isDirect: true, senderMemberId: 'bob' }));
		});

		expect(replyInput(root).props.placeholder).toBe('Reply to all…');

		await act(async () => {
			root.unmount();
		});
	});

	it('clears a pending confirmation chip when a new message arrives', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false, text: 'first' }));
		});
		await openReplyForNewest(root);
		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'hi everyone' } });
		});
		await act(async () => {
			sendButton(root).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(findSentConfirmation(root)).toBeDefined();

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false, text: 'second' }));
		});

		expect(findSentConfirmation(root)).toBeUndefined();

		await act(async () => {
			root.unmount();
		});
	});

	it('does not let a stale confirmation timer close a reply the user opened on a different entry', async () => {
		const root = await renderWidget();
		const widgetNode = () => root.root.findByProps({ 'data-testid': 'notch-widget' });
		const entryByText = (text: string) => {
			const candidates = root.root.findAll(
				(node) =>
					typeof node.props['data-testid'] === 'string' &&
					(node.props['data-testid'] as string).startsWith('history-entry-'),
			);
			const match = candidates.find((entry) =>
				entry.findAllByType('p').some((p) => p.props.children === text),
			);
			if (!match) throw new Error(`no history entry found for text: ${text}`);
			return match;
		};

		// A arrives, then B (A → history, B newest). No new-message clear is in
		// play by the time we reopen history (that path is covered separately).
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false, text: 'message A' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ isDirect: false, text: 'message B' }));
		});

		// Reply to B (the newest / full view) and send → chip + 1.5s timer.
		await openReplyForNewest(root);
		await act(async () => {
			replyInput(root).props.onChange({ target: { value: 'to B' } });
		});
		await act(async () => {
			sendButton(root).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(findSentConfirmation(root)).toBeDefined();

		// Before the timer fires, reopen history and open a reply on A instead.
		await act(async () => {
			widgetNode().props.onMouseEnter();
		});
		await act(async () => {
			root.root.findByProps({ className: 'notch-hover-target' }).props.onMouseEnter();
		});
		await act(async () => {
			entryByText('message A').findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});

		// Opening A's reply cancelled B's stale confirmation timer.
		expect(findSentConfirmation(root)).toBeUndefined();

		// Advancing past B's original 1.5s dwell must NOT close A's reply.
		await act(async () => {
			timers.advance(2_000);
		});

		// A's reply field is still open (its Send button is present).
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget reply-prune stale-timer guard (Plan 13 items 3–4)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			senderMemberId: 'alice-id',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date(Date.now()).toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: (_text: string) => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function widgetNode(root: ReturnType<typeof create>) {
		return root.root.findByProps({ 'data-testid': 'notch-widget' });
	}

	async function reopenHistory(root: ReturnType<typeof create>) {
		await act(async () => {
			widgetNode(root).props.onMouseEnter();
		});
		const hoverTarget = root.root.findByProps({ className: 'notch-hover-target' });
		await act(async () => {
			hoverTarget.props.onMouseEnter();
		});
	}

	function entryByText(root: ReturnType<typeof create>, text: string) {
		const candidates = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-'),
		);
		const match = candidates.find((entry) => entry.findAllByType('p').some((p) => p.props.children === text));
		if (!match) throw new Error(`no history entry found for text: ${text}`);
		return match;
	}

	function findSentConfirmation(root: ReturnType<typeof create>) {
		const matches = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('sent-confirmation-'),
		);
		return matches[0];
	}

	it('closes the reply and clears the confirmation chip exactly once when the replied-to entry is pruned from history', async () => {
		const root = await renderWidget();

		// 'expiring reply target' sits just inside the 60s window; a fresh
		// message keeps the notch reopened via history so the aging entry
		// stays visible (and repliable) until the next 1s prune tick.
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({ text: 'expiring reply target', receivedAt: new Date(Date.now() - 59_700).toISOString() }),
			);
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'keep message' }));
		});

		await reopenHistory(root);

		await act(async () => {
			entryByText(root, 'expiring reply target')
				.findByProps({ 'aria-label': 'Reply' })
				.props.onClick({ stopPropagation: () => {} });
		});
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(1);

		// Cross the 60s history boundary — the prune effect should close the
		// reply exactly once (no duplicate closeReply()/setState calls, no
		// thrown error) as its target entry disappears from `history`.
		await act(async () => {
			timers.advance(1_000);
		});

		expect(() => entryByText(root, 'expiring reply target')).toThrow();
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(0);
		expect(findSentConfirmation(root)).toBeUndefined();

		// Unmounting afterward must not throw or warn about a leaked timer —
		// clearSentConfirmation() in the prune effect already cancelled the
		// (never-armed, in this case) confirmation timer.
		await act(async () => {
			root.unmount();
		});
	});

	it('cancels the sent-confirmation timer when its entry is pruned, so it cannot later close an unrelated reply', async () => {
		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({ text: 'message A', receivedAt: new Date(Date.now() - 59_700).toISOString() }),
			);
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'message B' }));
		});

		await reopenHistory(root);

		// Reply to A (about to expire) and send successfully — chip + a 1.5s
		// SENT_CONFIRMATION_MS timer are now armed for A.
		await act(async () => {
			entryByText(root, 'message A')
				.findByProps({ 'aria-label': 'Reply' })
				.props.onClick({ stopPropagation: () => {} });
		});
		await act(async () => {
			entryByText(root, 'message A')
				.findByProps({ className: 'frosted-field' })
				.props.onChange({ target: { value: 'reply to A' } });
		});
		await act(async () => {
			entryByText(root, 'message A').findByProps({ 'aria-label': 'Send' }).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(findSentConfirmation(root)).toBeDefined();

		// Cross the 60s boundary — A is pruned from history while its
		// confirmation chip/timer is still pending.
		await act(async () => {
			timers.advance(1_000);
		});
		expect(() => entryByText(root, 'message A')).toThrow();
		expect(findSentConfirmation(root)).toBeUndefined();

		// Advance past A's original SENT_CONFIRMATION_MS dwell (1.5s). If the
		// prune effect had not cancelled A's timer, it would fire here and
		// call closeReply() — which must not be able to affect a reply opened
		// afterward on an unrelated entry.
		await act(async () => {
			timers.advance(1_500);
		});

		await act(async () => {
			entryByText(root, 'message B')
				.findByProps({ 'aria-label': 'Reply' })
				.props.onClick({ stopPropagation: () => {} });
		});
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(1);

		// A's long-dead timer (had it not been cancelled) would fire again
		// around this point in wall-clock terms; confirm B's reply survives.
		await act(async () => {
			timers.advance(2_000);
		});
		expect(root.root.findAllByProps({ 'aria-label': 'Send' }).length).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget message ticker wiring (Plan 13 item 7)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			senderMemberId: 'alice-id',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		electronApi = createMockElectronApi();
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: (_text: string) => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function findTickers(root: ReturnType<typeof create>) {
		return root.root.findAll((node) => node.props['data-testid'] === 'ticker');
	}

	it('renders the ticker for the newest message in the single/current-message view (phase "full")', async () => {
		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'a fresh message' }));
		});

		const tickers = findTickers(root);
		expect(tickers.length).toBe(1);
		expect(tickers[0]!.findByType('span').props.children).toBe('a fresh message');

		await act(async () => {
			root.unmount();
		});
	});

	it('keeps rendering the ticker while a reply is open on the newest message (replyingTo === newest.id)', async () => {
		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'reply target' }));
		});

		const replyButton = root.root.findByProps({ 'aria-label': 'Reply' });
		await act(async () => {
			replyButton.props.onClick({ stopPropagation: () => {} });
		});

		expect(findTickers(root).length).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});

	it('does NOT render the ticker in reopened history rows — those keep the plain ellipsis-collapsible text', async () => {
		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'older message' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'newest message' }));
		});

		// Reopen via hover so both messages render as `.notch-history-list`
		// rows (`collapsible: true`) instead of the single current-message view.
		const widgetNode = root.root.findByProps({ 'data-testid': 'notch-widget' });
		await act(async () => {
			widgetNode.props.onMouseEnter();
		});
		await act(async () => {
			root.root.findByProps({ className: 'notch-hover-target' }).props.onMouseEnter();
		});

		expect(findTickers(root).length).toBe(0);
		// Both rows are present, rendered via the collapsible/ellipsis path instead.
		const collapsedParagraphs = root.root.findAll(
			(node) => node.type === 'p' && typeof node.props.className === 'string' && node.props.className.includes('message-text'),
		);
		expect(collapsedParagraphs.length).toBe(2);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget image preview click-through authority (single-click-through-authority fix)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			images: [{ id: 'img-1', width: 100, height: 100, thumb: 'AAAA', mime: 'image/avif' }],
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		(globalThis as unknown as {
			window: {
				electronAPI: typeof electronApi;
				addEventListener: unknown;
				removeEventListener: unknown;
				innerWidth: number;
				innerHeight: number;
			};
		}).window = {
			electronAPI: electronApi,
			addEventListener: () => {},
			removeEventListener: () => {},
			innerWidth: 1280,
			innerHeight: 800,
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function imageThumb(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'image-preview-thumb' });
	}

	it('keeps the overlay active when a click preview closes while a hover preview is still up (does not send notchSetPreviewActive(false))', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		const thumb = imageThumb(root);
		await act(async () => {
			thumb.props.onMouseEnter();
		});
		// The hover preview commits after the 180ms debounce (see
		// useImagePreview.ts / PREVIEW_DEBOUNCE_MS).
		await act(async () => {
			timers.advance(PREVIEW_DEBOUNCE_MS);
		});

		await act(async () => {
			thumb.props.onClick({ stopPropagation: () => {} });
		});

		const previewActiveCalls: boolean[] = [];
		electronApi.notchSetPreviewActive = (active: boolean) => {
			previewActiveCalls.push(active);
			return Promise.resolve();
		};

		const overlay = root.root.findByProps({ className: 'image-lightbox-overlay' });
		await act(async () => {
			overlay.props.onClick();
		});

		expect(previewActiveCalls.length).toBeGreaterThan(0);
		expect(previewActiveCalls).not.toContain(false);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget hover Quick-Look overlay (#64)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let previewActiveCalls: boolean[];
	let timers: FakeTimers;

	function makeAlbumMessage(images: NotchMessage['images']): NotchMessage {
		return {
			sender: 'Alice',
			senderMemberId: 'alice-id',
			text: 'album',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			images,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();
		previewActiveCalls = [];
		electronApi.notchSetPreviewActive = (active: boolean) => {
			previewActiveCalls.push(active);
			return Promise.resolve();
		};
		(globalThis as unknown as {
			window: {
				electronAPI: typeof electronApi;
				addEventListener: unknown;
				removeEventListener: unknown;
				innerWidth: number;
				innerHeight: number;
			};
		}).window = {
			electronAPI: electronApi,
			addEventListener: () => {},
			removeEventListener: () => {},
			innerWidth: 1280,
			innerHeight: 800,
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function thumbs(root: ReturnType<typeof create>) {
		return root.root.findAllByProps({ className: 'image-preview-thumb' });
	}

	function overlayNodes(root: ReturnType<typeof create>) {
		return root.root.findAll((node) => node.props['data-testid'] === 'image-preview-overlay');
	}

	it('renders the hover overlay after the debounce and paints the hovered thumbnail', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeAlbumMessage([
					{ id: 'img-1', width: 100, height: 80, thumb: 'THUMBONE', mime: 'image/avif' },
					{ id: 'img-2', width: 120, height: 90, thumb: 'THUMBTWO', mime: 'image/avif' },
				]),
			);
		});

		expect(overlayNodes(root).length).toBe(0);

		await act(async () => {
			thumbs(root)[1]!.props.onMouseEnter();
		});
		expect(overlayNodes(root).length).toBe(0);
		expect(previewActiveCalls.filter((value) => value).length).toBe(0);

		await act(async () => {
			timers.advance(PREVIEW_DEBOUNCE_MS);
		});

		expect(overlayNodes(root).length).toBe(1);
		const overlayImg = overlayNodes(root)[0]!.findByType('img');
		expect(overlayImg.props.src).toContain('THUMBTWO');
		expect(previewActiveCalls).toContain(true);
		expect(
			root.root.findAll((node) => typeof node.props.className === 'string' && node.props.className.includes('notch-root-preview-active'))
				.length,
		).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});

	it('does not stack the hover overlay on top of the click lightbox', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeAlbumMessage([{ id: 'img-1', width: 100, height: 80, thumb: 'THUMBONE', mime: 'image/avif' }]),
			);
		});

		const thumb = thumbs(root)[0]!;
		await act(async () => {
			thumb.props.onMouseEnter();
			timers.advance(PREVIEW_DEBOUNCE_MS);
		});
		expect(overlayNodes(root).length).toBe(1);

		await act(async () => {
			thumb.props.onClick({ stopPropagation: () => {} });
		});

		expect(root.root.findAllByProps({ className: 'image-lightbox-overlay' }).length).toBe(1);
		expect(overlayNodes(root).length).toBe(0);

		await act(async () => {
			root.unmount();
		});
	});

	it('restores compact width when neither preview surface is showing', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeAlbumMessage([{ id: 'img-1', width: 100, height: 80, thumb: 'THUMBONE', mime: 'image/avif' }]),
			);
		});

		const thumb = thumbs(root)[0]!;
		await act(async () => {
			thumb.props.onMouseEnter();
			timers.advance(PREVIEW_DEBOUNCE_MS);
		});
		expect(previewActiveCalls).toContain(true);

		const widget = root.root.findByProps({ 'data-testid': 'notch-widget' });
		await act(async () => {
			thumb.props.onMouseLeave();
			widget.props.onMouseLeave();
		});

		expect(overlayNodes(root).length).toBe(0);
		expect(previewActiveCalls.at(-1)).toBe(false);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget image preview Escape close', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			images: [{ id: 'img-1', width: 100, height: 100, thumb: 'AAAA', mime: 'image/avif' }],
			...overrides,
		};
	}

	beforeEach(() => {
		electronApi = createMockElectronApi();
		const windowListeners = new Map<string, EventListenerOrEventListenerObject[]>();
		const addListener = (type: string, listener: EventListenerOrEventListenerObject) => {
			windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]);
		};
		const removeListener = (type: string, listener: EventListenerOrEventListenerObject) => {
			windowListeners.set(type, (windowListeners.get(type) ?? []).filter((l) => l !== listener));
		};
		(globalThis as unknown as {
			window: {
				electronAPI: typeof electronApi;
				addEventListener: typeof addListener;
				removeEventListener: typeof removeListener;
				dispatchEvent: (e: Event) => boolean;
			};
		}).window = {
			electronAPI: electronApi,
			addEventListener: addListener as unknown as typeof window.addEventListener,
			removeEventListener: removeListener as unknown as typeof window.removeEventListener,
			dispatchEvent: (e: Event) => {
				for (const listener of windowListeners.get(e.type) ?? []) {
					if (typeof listener === 'function') listener(e);
					else listener.handleEvent(e);
				}
				return true;
			},
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function findLightboxOverlay(root: ReturnType<typeof create>) {
		return root.root.findAll((node) => node.props.className === 'image-lightbox-overlay')[0];
	}

	it('closes the image preview overlay when Escape is pressed', async () => {
		const previewActiveCalls: boolean[] = [];
		electronApi.notchSetPreviewActive = (active: boolean) => {
			previewActiveCalls.push(active);
			return Promise.resolve();
		};

		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage());
		});

		const thumb = root.root.findByProps({ className: 'image-preview-thumb' });
		await act(async () => {
			thumb.props.onClick({ stopPropagation: () => {} });
		});

		expect(findLightboxOverlay(root)).toBeDefined();
		expect(previewActiveCalls).toContain(true);

		await act(async () => {
			window.dispatchEvent({
				type: 'keydown',
				key: 'Escape',
				stopPropagation: () => {},
			} as Event);
		});

		expect(findLightboxOverlay(root)).toBeUndefined();
		expect(previewActiveCalls).toContain(false);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget renderer memory (#90)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date(Date.now()).toISOString(),
			images: [{ id: 'img-expire', width: 100, height: 100, thumb: 'AAAA', mime: 'image/avif' }],
			...overrides,
		};
	}

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
		clearFullImageCache();
		electronApi = createMockElectronApi();
		(globalThis as unknown as {
			window: {
				electronAPI: typeof electronApi;
				addEventListener: () => void;
				removeEventListener: () => void;
			};
		}).window = {
			electronAPI: electronApi,
			addEventListener: () => {},
			removeEventListener: () => {},
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		timers.restore();
		clearFullImageCache();
		delete (globalThis as unknown as { window?: unknown }).window;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	function findLightboxOverlay(root: ReturnType<typeof create>) {
		return root.root.findAll((node) => node.props.className === 'image-lightbox-overlay')[0];
	}

	it('prunes fullImageCache when history drops an image id', async () => {
		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					text: 'expire message',
					receivedAt: new Date(Date.now() - NOTCH_HISTORY_MS + 300).toISOString(),
				}),
			);
		});
		setFullImageCacheEntry('img-expire', { data: 'cached-bytes', mime: 'image/avif' });
		expect(fullImageCacheHas('img-expire')).toBe(true);

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'keep message', images: [] }));
		});

		await act(async () => {
			timers.advance(1_000);
		});

		expect(fullImageCacheHas('img-expire')).toBe(false);

		await act(async () => {
			root.unmount();
		});
	});

	it('closes the lightbox when the previewed image is pruned from history', async () => {
		electronApi.fetchFullImage = () =>
			Promise.resolve({ ok: true as const, data: 'full-bytes', mime: 'image/avif' });

		const root = await renderWidget();

		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					text: 'expire message',
					receivedAt: new Date(Date.now() - NOTCH_HISTORY_MS + 300).toISOString(),
				}),
			);
		});

		const thumb = root.root.findByProps({ className: 'image-preview-thumb' });
		await act(async () => {
			thumb.props.onClick({ stopPropagation: () => {} });
			await Promise.resolve();
		});
		expect(findLightboxOverlay(root)).toBeDefined();
		expect(fullImageCacheHas('img-expire')).toBe(true);

		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'keep message', images: [] }));
		});

		await act(async () => {
			timers.advance(1_000);
		});

		expect(findLightboxOverlay(root)).toBeUndefined();
		expect(fullImageCacheHas('img-expire')).toBe(false);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget own private messages (#123)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let sentCalls: Array<[string, string, string | undefined]>;

	const ownIdentity = {
		memberId: 'me-uuid',
		displayName: 'Rodgi',
		presenceStatus: 'online' as const,
		effectiveStatus: 'online' as const,
	};
	const circles = [
		{
			code: 'test-circle',
			groupId: 'group-id',
			isConnected: true,
			relayUrl: 'ws://127.0.0.1:1',
			members: [
				{ memberId: 'me-uuid', displayName: 'Rodgi', joinedAt: '2026-01-01T00:00:00.000Z' },
				{ memberId: 'peer-uuid', displayName: 'Bob', joinedAt: '2026-01-01T00:00:00.000Z' },
			],
		},
	];

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Bob',
			senderMemberId: 'peer-uuid',
			text: 'hello',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		electronApi = createMockElectronApi();
		electronApi.getState = () => Promise.resolve({ identity: ownIdentity, circles } as never);
		sentCalls = [];
		electronApi.sendChat = (code: string, text: string, to?: string) => {
			sentCalls.push([code, text, to]);
			return Promise.resolve({ ok: true });
		};
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = {
			electronAPI: electronApi,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: (_text: string) => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
	});

	async function renderWidget() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		return root!;
	}

	async function reopenHistory(root: ReturnType<typeof create>) {
		await act(async () => {
			root.root.findByProps({ 'data-testid': 'notch-widget' }).props.onMouseEnter();
		});
		await act(async () => {
			root.root.findByProps({ className: 'notch-hover-target' }).props.onMouseEnter();
		});
	}

	function entryByText(root: ReturnType<typeof create>, text: string) {
		const candidates = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-'),
		);
		const match = candidates.find((entry) =>
			entry.findAllByType('p').some((p) => p.props.children === text),
		);
		if (!match) throw new Error(`no history entry found for text: ${text}`);
		return match;
	}

	async function openReplyOn(entry: ReturnType<typeof entryByText>) {
		await act(async () => {
			entry.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});
	}

	it('shows an own DM in history as "Me → <recipient>" with the lock symbol', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'incoming' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					text: 'my private note',
					sender: 'Rodgi',
					senderMemberId: 'me-uuid',
					recipientMemberId: 'peer-uuid',
					isDirect: true,
					isOwn: true,
				}),
			);
		});

		await reopenHistory(root);

		const row = entryByText(root, 'my private note');
		expect(row.findByProps({ className: 'sender' }).props.children).toBe('Me → Bob');
		expect(row.findAll((node) => node.props.children === '🔒').length).toBeGreaterThan(0);

		await act(async () => {
			root.unmount();
		});
	});

	it('uses the recipient name in the reply placeholder of an own DM', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'incoming' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					text: 'my private note',
					sender: 'Rodgi',
					senderMemberId: 'me-uuid',
					recipientMemberId: 'peer-uuid',
					isDirect: true,
					isOwn: true,
				}),
			);
		});
		await reopenHistory(root);
		await openReplyOn(entryByText(root, 'my private note'));

		expect(root.root.findByProps({ className: 'frosted-field' }).props.placeholder).toBe('Private to Bob…');

		await act(async () => {
			root.unmount();
		});
	});

	it('a reply to an own DM goes to the recipient, never to ourselves, and confirms "Sent to Bob"', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'incoming' }));
		});
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					text: 'my private note',
					sender: 'Rodgi',
					senderMemberId: 'me-uuid',
					recipientMemberId: 'peer-uuid',
					isDirect: true,
					isOwn: true,
				}),
			);
		});
		await reopenHistory(root);
		await openReplyOn(entryByText(root, 'my private note'));

		await act(async () => {
			root.root.findByProps({ className: 'frosted-field' }).props.onChange({ target: { value: 'hi bob' } });
		});
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Send' }).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(sentCalls).toEqual([['test-circle', 'hi bob', 'peer-uuid']]);
		const chip = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('sent-confirmation-'),
		)[0];
		expect(chip!.props.children).toEqual([expect.anything(), 'Sent to Bob']);

		await act(async () => {
			root.unmount();
		});
	});

	it('locks the private toggle on an own broadcast entry, so it cannot be turned into a private reply to ourselves', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'incoming' }));
		});
		electronApi.sendChat = (code: string, text: string, to?: string) => {
			sentCalls.push([code, text, to]);
			electronApi.simulateNotchMessage(
				makeMessage({
					text,
					sender: 'Rodgi',
					senderMemberId: 'me-uuid',
					isDirect: false,
					isOwn: true,
					silent: true,
				}),
			);
			return Promise.resolve({ ok: true });
		};
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});
		await act(async () => {
			root.root.findByProps({ className: 'frosted-field' }).props.onChange({ target: { value: 'hi all' } });
		});
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Send' }).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		await reopenHistory(root);
		await openReplyOn(entryByText(root, 'hi all'));

		expect(root.root.findByProps({ className: 'channel-toggle' }).props.disabled).toBe(true);

		await act(async () => {
			root.unmount();
		});
	});

	it('does not show a private notch reply twice when main emits the silent own echo (D2)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'incoming', isDirect: true }));
		});
		electronApi.sendChat = (code: string, text: string, to?: string) => {
			sentCalls.push([code, text, to]);
			electronApi.simulateNotchMessage(
				makeMessage({
					text,
					sender: 'Rodgi',
					senderMemberId: 'me-uuid',
					isDirect: true,
					recipientMemberId: to,
					isOwn: true,
					silent: true,
				}),
			);
			return Promise.resolve({ ok: true });
		};
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});
		await act(async () => {
			root.root.findByProps({ className: 'frosted-field' }).props.onChange({ target: { value: 'hi bob' } });
		});
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Send' }).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		await reopenHistory(root);

		const copies = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-') &&
				node.findAllByType('p').some((p) => p.props.children === 'hi bob'),
		);
		expect(copies.length).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});

	it('keeps a broadcast reply in history exactly once from main silent own echo (D2)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'incoming' }));
		});
		electronApi.sendChat = (code: string, text: string, to?: string) => {
			sentCalls.push([code, text, to]);
			electronApi.simulateNotchMessage(
				makeMessage({
					text,
					sender: 'Rodgi',
					senderMemberId: 'me-uuid',
					isDirect: false,
					isOwn: true,
					silent: true,
				}),
			);
			return Promise.resolve({ ok: true });
		};
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});
		await act(async () => {
			root.root.findByProps({ className: 'frosted-field' }).props.onChange({ target: { value: 'hi all' } });
		});
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Send' }).props.onClick();
			await Promise.resolve();
			await Promise.resolve();
			await Promise.resolve();
		});
		await reopenHistory(root);

		const copies = root.root.findAll(
			(node) =>
				typeof node.props['data-testid'] === 'string' &&
				(node.props['data-testid'] as string).startsWith('history-entry-') &&
				node.findAllByType('p').some((p) => p.props.children === 'hi all'),
		);
		expect(copies.length).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});
});

describe('NotchWidget M3 parity and hardening', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let originalResizeObserver: unknown;
	let originalDocument: unknown;
	let originalImage: unknown;
	let originalClipboardItem: unknown;
	let timers: FakeTimers;

	function makeMessage(overrides: Partial<NotchMessage> = {}): NotchMessage {
		return {
			sender: 'Alice',
			senderMemberId: 'alice-uuid',
			text: 'Hello from Alice',
			isDirect: false,
			group: 'test-circle',
			groupColor: '#3b82f6',
			receivedAt: new Date().toISOString(),
			...overrides,
		};
	}

	beforeEach(() => {
		clearFullImageCache();
		timers = new FakeTimers();
		timers.install();
		electronApi = createMockElectronApi();

		const windowListeners = new Map<string, EventListenerOrEventListenerObject[]>();
		const addListener = (type: string, listener: EventListenerOrEventListenerObject) => {
			windowListeners.set(type, [...(windowListeners.get(type) ?? []), listener]);
		};
		const removeListener = (type: string, listener: EventListenerOrEventListenerObject) => {
			windowListeners.set(type, (windowListeners.get(type) ?? []).filter((l) => l !== listener));
		};

		(globalThis as unknown as {
			window: {
				electronAPI: typeof electronApi;
				innerWidth: number;
				innerHeight: number;
				addEventListener: typeof addListener;
				removeEventListener: typeof removeListener;
				dispatchEvent: (e: Event) => boolean;
				getSelection: () => { toString: () => string } | null;
			};
		}).window = {
			electronAPI: electronApi,
			innerWidth: 1200,
			innerHeight: 800,
			addEventListener: addListener as unknown as typeof window.addEventListener,
			removeEventListener: removeListener as unknown as typeof window.removeEventListener,
			dispatchEvent: (e: Event) => {
				for (const listener of windowListeners.get(e.type) ?? []) {
					if (typeof listener === 'function') listener(e);
					else listener.handleEvent(e);
				}
				return true;
			},
			getSelection: () => null,
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: { writeText: () => Promise.resolve(), write: () => Promise.resolve() },
		};
		originalResizeObserver = (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
		FakeResizeObserver.instances = [];
		(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = FakeResizeObserver;
		originalDocument = (globalThis as unknown as { document?: unknown }).document;
		originalImage = (globalThis as unknown as { Image?: unknown }).Image;
		originalClipboardItem = (globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem;
	});

	afterEach(() => {
		timers.restore();
		clearFullImageCache();
		delete (globalThis as unknown as { window?: unknown }).window;
		delete (globalThis as unknown as { navigator?: unknown }).navigator;
		(globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver = originalResizeObserver;
		(globalThis as unknown as { document?: unknown }).document = originalDocument;
		(globalThis as unknown as { Image?: unknown }).Image = originalImage;
		(globalThis as unknown as { ClipboardItem?: unknown }).ClipboardItem = originalClipboardItem;
	});

	async function renderWidget(mockEl: { offsetHeight: number } = { offsetHeight: 140 }) {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = create(
				<AppProvider>
					<NotchWidget />
				</AppProvider>,
				{ createNodeMock: () => mockEl },
			);
			await Promise.resolve();
		});
		return root!;
	}

	it('H1: uses unified fetchFullImage, renders image/avif thumbnails, image/gif lightbox, and catches rejection cleanly', async () => {
		electronApi.fetchFullImage = (_code: string, r2Key: string) => {
			if (r2Key === 'gif-key-00000001') {
				return Promise.resolve({ ok: true as const, data: 'GIF_FULL_B64', mime: 'image/gif' });
			}
			return Promise.reject(new Error('network down'));
		};

		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					images: [
						{ id: 'gif-key-00000001', thumb: 'AVIF_THUMB_1', width: 200, height: 150, mime: 'image/gif' },
						{ id: 'fail-key-0000001', thumb: 'AVIF_THUMB_2', width: 200, height: 150 },
					],
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		const thumbs = root.root.findAllByProps({ className: 'image-preview-thumb' });
		expect(thumbs[0]!.props.src).toBe('data:image/avif;base64,AVIF_THUMB_1');
		expect(thumbs[1]!.props.src).toBe('data:image/avif;base64,AVIF_THUMB_2');

		await act(async () => {
			thumbs[0]!.props.onClick({ stopPropagation: () => {} });
		});
		const lightboxImg = root.root.findByProps({ className: 'image-lightbox-card' }).findByType('img');
		expect(lightboxImg.props.src).toBe('data:image/gif;base64,GIF_FULL_B64');

		await act(async () => {
			root.root.findByProps({ className: 'image-lightbox-overlay' }).props.onClick();
		});

		await act(async () => {
			thumbs[1]!.props.onClick({ stopPropagation: () => {} });
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(root.root.findByProps({ className: 'image-lightbox-error' }).props.children).toEqual([
			'⚠️ ',
			'network down',
		]);

		await act(async () => {
			root.unmount();
		});
	});

	it('H2: updates ImagePreviewOverlay notchHeight when ResizeObserver measures a changed offsetHeight', async () => {
		const mockEl = { offsetHeight: 110 };
		const root = await renderWidget(mockEl);
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					images: [{ id: 'hover-img-000001', thumb: 'THUMB', width: 200, height: 150 }],
				}),
			);
		});

		const thumb = root.root.findByProps({ className: 'image-preview-thumb' });
		await act(async () => {
			thumb.props.onMouseEnter();
			timers.advance(PREVIEW_DEBOUNCE_MS);
		});
		expect(root.root.findByProps({ previewImageID: 'hover-img-000001' }).props.notchHeight).toBe(110);

		mockEl.offsetHeight = 230;
		await act(async () => {
			FakeResizeObserver.instances[0]!.fire();
			timers.advance(RESIZE_REPORT_DEBOUNCE_MS);
		});
		expect(root.root.findByProps({ previewImageID: 'hover-img-000001' }).props.notchHeight).toBe(230);

		await act(async () => {
			root.unmount();
		});
	});

	it('H4: preserves replyPrivate while replyingTo is active when onNotchUpdate fires, and updates it when idle', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'broadcast', isDirect: false }));
		});

		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});
		expect(root.root.findByProps({ className: 'channel-toggle' }).props['aria-label']).toBe('Reply to all');

		await act(async () => {
			electronApi.simulateNotchUpdate({ isDirect: true });
		});
		expect(root.root.findByProps({ className: 'channel-toggle' }).props['aria-label']).toBe('Reply to all');

		await act(async () => {
			root.root.findByProps({ className: 'frosted-field' }).props.onKeyDown({ key: 'Escape' });
		});
		await act(async () => {
			electronApi.simulateNotchUpdate({ isDirect: true });
		});
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});
		expect(root.root.findByProps({ className: 'channel-toggle' }).props['aria-label']).toBe('Reply to all');

		await act(async () => {
			root.unmount();
		});
	});

	it('M1: renders .notch-unread-dot in the sliver when retracted unread and clears it on hover reopen', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'unread test' }));
		});
		expect(root.root.findAllByProps({ 'data-testid': 'notch-unread-dot' })).toHaveLength(0);

		await act(async () => {
			timers.advance(NOTCH_RETRACT_AT_MS);
		});
		expect(root.root.findAllByProps({ 'data-testid': 'notch-unread-dot' })).toHaveLength(1);

		await act(async () => {
			root.root.findByProps({ className: 'notch-hover-target' }).props.onMouseEnter();
		});
		expect(root.root.findAllByProps({ 'data-testid': 'notch-unread-dot' })).toHaveLength(0);

		await act(async () => {
			root.unmount();
		});
	});

	it('M6: Escape key closes hover-overlay and disarms notchSetPreviewActive', async () => {
		const previewCalls: boolean[] = [];
		electronApi.notchSetPreviewActive = (active: boolean) => {
			previewCalls.push(active);
			return Promise.resolve();
		};
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					images: [{ id: 'hover-esc-000001', thumb: 'THUMB', width: 200, height: 150 }],
				}),
			);
		});

		const thumb = root.root.findByProps({ className: 'image-preview-thumb' });
		await act(async () => {
			thumb.props.onMouseEnter();
			timers.advance(PREVIEW_DEBOUNCE_MS);
		});
		expect(root.root.findAllByProps({ 'data-testid': 'image-preview-overlay' })).toHaveLength(1);
		expect(previewCalls.at(-1)).toBe(true);

		let stopped = false;
		await act(async () => {
			(globalThis as unknown as { window: { dispatchEvent: (e: unknown) => void } }).window.dispatchEvent({
				type: 'keydown',
				key: 'Escape',
				stopPropagation: () => {
					stopped = true;
				},
			});
		});

		expect(stopped).toBe(true);
		expect(root.root.findAllByProps({ 'data-testid': 'image-preview-overlay' })).toHaveLength(0);
		expect(previewCalls.at(-1)).toBe(false);

		await act(async () => {
			root.unmount();
		});
	});

	it('L4: copies hovered thumbnail image via hover-"C" and per-thumbnail copy button', async () => {
		const decodedSrcs: string[] = [];
		const clipboardWrites: unknown[] = [];

		(globalThis as unknown as { ClipboardItem: unknown }).ClipboardItem = class MockClipboardItem {
			items: Record<string, Blob>;
			constructor(items: Record<string, Blob>) {
				this.items = items;
			}
		};
		(globalThis as unknown as { Image: unknown }).Image = class MockImage {
			naturalWidth = 10;
			naturalHeight = 10;
			onload: (() => void) | null = null;
			set src(value: string) {
				decodedSrcs.push(value);
				queueMicrotask(() => this.onload?.());
			}
		};
		(globalThis as unknown as { document: unknown }).document = {
			createElement: () => ({
				width: 0,
				height: 0,
				getContext: () => ({ drawImage: () => {} }),
				toBlob: (cb: (b: Blob) => void) => cb(new Blob(['png'])),
			}),
		};
		(globalThis as unknown as { navigator: unknown }).navigator = {
			clipboard: {
				writeText: () => Promise.resolve(),
				write: (items: unknown[]) => {
					clipboardWrites.push(items);
					return Promise.resolve();
				},
			},
		};

		electronApi.fetchFullImage = (_code: string, r2Key: string) =>
			Promise.resolve({ ok: true as const, data: `FULL_${r2Key}`, mime: 'image/gif' });

		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					images: [
						{ id: 'img-first-000001', thumb: 'T1', width: 100, height: 100 },
						{ id: 'img-second-00002', thumb: 'T2', width: 100, height: 100, mime: 'image/gif' },
					],
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		await act(async () => {
			root.root.findByProps({ 'data-testid': 'notch-widget' }).props.onMouseEnter();
		});
		const thumbs = root.root.findAllByProps({ className: 'image-preview-thumb' });
		await act(async () => {
			thumbs[1]!.props.onMouseEnter();
		});
		await act(async () => {
			electronApi.triggerCopyHovered();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(decodedSrcs).toContain('data:image/gif;base64,FULL_img-second-00002');
		expect(clipboardWrites).toHaveLength(1);

		const copyBtn = root.root.findByProps({ 'data-testid': 'image-thumb-copy-img-first-000001' });
		await act(async () => {
			copyBtn.props.onClick({ stopPropagation: () => {} });
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(decodedSrcs).toContain('data:image/gif;base64,FULL_img-first-000001');
		expect(root.root.findByProps({ 'data-testid': 'image-thumb-copy-img-first-000001' }).props.children).toBe('✓');

		await act(async () => {
			root.unmount();
		});
	});

	it('opens clickable URLs in reopened history via electronAPI.openExternalUrl', async () => {
		const openedUrls: string[] = [];
		electronApi.openExternalUrl = (url: string) => {
			openedUrls.push(url);
			return Promise.resolve({ ok: true });
		};
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(makeMessage({ text: 'Visit https://munkel.app/release now!' }));
		});
		await act(async () => {
			root.root.findByProps({ 'data-testid': 'notch-widget' }).props.onMouseEnter();
		});
		await act(async () => {
			root.root.findByProps({ className: 'notch-hover-target' }).props.onMouseEnter();
		});

		const link = root.root.findByProps({ className: 'message-link' });
		expect(link.props.href).toBe('https://munkel.app/release');
		await act(async () => {
			link.props.onPointerDown({ clientX: 10, clientY: 10 });
			link.props.onClick({
				clientX: 10,
				clientY: 10,
				preventDefault: () => {},
				stopPropagation: () => {},
			});
		});
		expect(openedUrls).toEqual(['https://munkel.app/release']);

		await act(async () => {
			root.unmount();
		});
	});

	it('coerces untrusted MIME types like image/svg+xml to image/avif in lightbox data URLs', async () => {
		electronApi.fetchFullImage = () =>
			Promise.resolve({ ok: true as const, data: 'UNTRUSTED_B64', mime: 'image/svg+xml' });

		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					images: [{ id: 'svg-key-00000001', thumb: 'THUMB', width: 200, height: 150, mime: 'image/svg+xml' }],
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		const thumb = root.root.findByProps({ className: 'image-preview-thumb' });
		await act(async () => {
			thumb.props.onClick({ stopPropagation: () => {} });
		});
		const lightboxImg = root.root.findByProps({ className: 'image-lightbox-card' }).findByType('img');
		expect(lightboxImg.props.src).toBe('data:image/avif;base64,UNTRUSTED_B64');

		await act(async () => {
			root.unmount();
		});
	});

	it('prefetches fetchFullImage automatically when an own image message arrives', async () => {
		let fetchCalls = 0;
		electronApi.fetchFullImage = () => {
			fetchCalls += 1;
			return Promise.resolve({ ok: true as const, data: 'OWN_B64', mime: 'image/avif' });
		};

		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					isOwn: true,
					silent: false,
					images: [{ id: 'own-img-00000001', thumb: 'OWN_THUMB', width: 120, height: 90 }],
				}),
			);
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(fetchCalls).toBe(1);

		await act(async () => {
			root.unmount();
		});
	});

	it('renders zero title attributes inside NotchWidget (capture-proof tooltip policy)', async () => {
		const root = await renderWidget();
		await act(async () => {
			electronApi.simulateNotchMessage(
				makeMessage({
					images: [{ id: 'no-title-img-001', thumb: 'THUMB', width: 100, height: 100 }],
				}),
			);
		});
		await act(async () => {
			root.root.findByProps({ 'aria-label': 'Reply' }).props.onClick({ stopPropagation: () => {} });
		});

		const nodesWithTitle = root.root.findAll((node) => typeof node.props.title === 'string');
		expect(nodesWithTitle).toHaveLength(0);

		await act(async () => {
			root.unmount();
		});
	});
});
