import { describe, expect, it } from 'bun:test';
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';
import { DEFAULT_PALETTE_HOTKEY } from '../../shared/accelerator';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { parseSafeExternalUrl, registerWindowHandlers, type WindowHandlersDeps } from '../window-handlers';

type SenderRole = 'menu' | 'palette' | 'notch' | 'foreign' | 'null';

function createHarness(options: { isDev?: boolean; nullWindows?: boolean; openExternalError?: boolean } = {}) {
	const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
	const called = new Map<string, number>();
	const openedUrls: string[] = [];
	const preferredDisplaysSet: Array<number | null> = [];
	const bump = (name: string) => {
		called.set(name, (called.get(name) ?? 0) + 1);
	};

	const menuSender = { id: 'menu-wc' } as unknown as WebContents;
	const paletteSender = { id: 'palette-wc' } as unknown as WebContents;
	const notchSender = { id: 'notch-wc' } as unknown as WebContents;
	const foreignSender = { id: 'foreign-wc' } as unknown as WebContents;
	const nullSender = { id: 'null-wc' } as unknown as WebContents;

	const hiddenCalls = { menu: 0, palette: 0, notch: 0, foreign: 0 };
	const menuWindow = { hide: () => { hiddenCalls.menu += 1; } } as unknown as BrowserWindow;
	const paletteWindow = { hide: () => { hiddenCalls.palette += 1; } } as unknown as BrowserWindow;
	const notchWindow = { hide: () => { hiddenCalls.notch += 1; } } as unknown as BrowserWindow;
	const foreignWindow = { hide: () => { hiddenCalls.foreign += 1; } } as unknown as BrowserWindow;

	const senderMap = new Map<WebContents, BrowserWindow>([
		[menuSender, menuWindow],
		[paletteSender, paletteWindow],
		[notchSender, notchWindow],
		[foreignSender, foreignWindow],
	]);

	const displays = [
		{ id: 1, label: 'Display 1', isPrimary: true },
		{ id: 2, label: 'Display 2', isPrimary: false },
	];

	const deps: WindowHandlersDeps = {
		windows: {
			getMenuWindow: () => (options.nullWindows ? null : menuWindow),
			getPaletteWindow: () => (options.nullWindows ? null : paletteWindow),
			getNotchWindow: () => (options.nullWindows ? null : notchWindow),
			fromWebContents: (sender) => (options.nullWindows ? null : (senderMap.get(sender) ?? null)),
		},
		ipcMain: {
			handle: (channel, listener) => {
				handlers.set(channel, listener as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown);
			},
		},
		isDev: options.isDev ?? true,
		showPalette: () => bump(IPC_CHANNELS.SHOW_PALETTE),
		quitApp: () => bump(IPC_CHANNELS.QUIT_APP),
		focusNotchForReply: () => bump(IPC_CHANNELS.NOTCH_BEGIN_REPLY),
		unfocusNotchAfterReply: () => bump(IPC_CHANNELS.NOTCH_END_REPLY),
		setNotchInteractive: () => bump(IPC_CHANNELS.NOTCH_SET_INTERACTIVE),
		requestNotchHide: () => bump(IPC_CHANNELS.NOTCH_EMPTY),
		resizeNotchToContent: () => bump(IPC_CHANNELS.NOTCH_RESIZE),
		setHoverCopyActive: () => {
			bump(IPC_CHANNELS.NOTCH_SET_HOVER_COPY);
			return true;
		},
		setNotchPreviewActive: () => bump(IPC_CHANNELS.NOTCH_SET_PREVIEW_ACTIVE),
		openExternal: async (url) => {
			bump(IPC_CHANNELS.OPEN_EXTERNAL_URL);
			if (options.openExternalError) throw new Error('open failed');
			openedUrls.push(url);
		},
		startGitHubLogin: () => bump(IPC_CHANNELS.START_GITHUB_LOGIN),
		cancelGitHubLogin: () => bump(IPC_CHANNELS.CANCEL_GITHUB_LOGIN),
		checkForUpdates: () => {
			bump(IPC_CHANNELS.CHECK_FOR_UPDATES);
			return { ok: true };
		},
		installUpdate: () => {
			bump(IPC_CHANNELS.INSTALL_UPDATE);
			return { ok: true };
		},
		confirmInstallUpdate: () => {
			bump(IPC_CHANNELS.CONFIRM_INSTALL_UPDATE);
			return { ok: true };
		},
		cancelInstallUpdate: () => {
			bump(IPC_CHANNELS.CANCEL_INSTALL_UPDATE);
			return { ok: true };
		},
		getLaunchAtLogin: () => {
			bump(IPC_CHANNELS.GET_LAUNCH_AT_LOGIN);
			return true;
		},
		setLaunchAtLogin: () => {
			bump(IPC_CHANNELS.SET_LAUNCH_AT_LOGIN);
			return true;
		},
		getAutoUpdateCheck: () => {
			bump(IPC_CHANNELS.GET_AUTO_UPDATE_CHECK);
			return false;
		},
		setAutoUpdateCheck: () => {
			bump(IPC_CHANNELS.SET_AUTO_UPDATE_CHECK);
			return true;
		},
		getLastPaletteTarget: () => {
			bump(IPC_CHANNELS.GET_LAST_PALETTE_TARGET);
			return { channel: 'blue-table-42', member: 'm-1' };
		},
		setLastPaletteTarget: () => bump(IPC_CHANNELS.SET_LAST_PALETTE_TARGET),
		getPaletteHotkey: () => {
			bump(IPC_CHANNELS.GET_PALETTE_HOTKEY);
			return 'Ctrl+Alt+M';
		},
		setPaletteHotkey: () => {
			bump(IPC_CHANNELS.SET_PALETTE_HOTKEY);
			return { ok: true, accelerator: 'Ctrl+Alt+K' };
		},
		getAllowInScreenshots: () => {
			bump(IPC_CHANNELS.GET_ALLOW_IN_SCREENSHOTS);
			return true;
		},
		setAllowInScreenshots: () => {
			bump(IPC_CHANNELS.SET_ALLOW_IN_SCREENSHOTS);
			return true;
		},
		getShowOwnMessages: () => {
			bump(IPC_CHANNELS.GET_SHOW_OWN_MESSAGES);
			return false;
		},
		setShowOwnMessages: () => {
			bump(IPC_CHANNELS.SET_SHOW_OWN_MESSAGES);
			return true;
		},
		getDisplays: () => {
			bump(IPC_CHANNELS.GET_DISPLAYS);
			return displays;
		},
		getPreferredDisplay: () => {
			bump(IPC_CHANNELS.GET_PREFERRED_DISPLAY);
			return 2;
		},
		setPreferredDisplay: (displayId) => {
			bump(IPC_CHANNELS.SET_PREFERRED_DISPLAY);
			preferredDisplaysSet.push(displayId);
			return true;
		},
		showAbout: () => bump(IPC_CHANNELS.SHOW_ABOUT),
	};

	registerWindowHandlers(deps);

	const senderFor = (role: SenderRole): WebContents => {
		switch (role) {
			case 'menu':
				return menuSender;
			case 'palette':
				return paletteSender;
			case 'notch':
				return notchSender;
			case 'foreign':
				return foreignSender;
			case 'null':
				return nullSender;
		}
	};

	const invoke = (channel: string, role: SenderRole, ...args: unknown[]) => {
		const handler = handlers.get(channel);
		if (!handler) throw new Error(`Missing handler for ${channel}`);
		return handler({ sender: senderFor(role) } as IpcMainInvokeEvent, ...args);
	};

	return { handlers, called, hiddenCalls, openedUrls, preferredDisplaysSet, senderFor, invoke };
}

interface ChannelCase {
	channel: string;
	args: unknown[];
	allowedRoles: SenderRole[];
	expectedAllowedResult?: unknown;
	expectedRejectedResult?: unknown;
}

const CHANNEL_MATRIX: ChannelCase[] = [
	{ channel: IPC_CHANNELS.SHOW_PALETTE, args: [], allowedRoles: ['menu'] },
	{ channel: IPC_CHANNELS.QUIT_APP, args: [], allowedRoles: ['menu'] },
	{ channel: IPC_CHANNELS.NOTCH_BEGIN_REPLY, args: [], allowedRoles: ['notch'] },
	{ channel: IPC_CHANNELS.NOTCH_END_REPLY, args: [], allowedRoles: ['notch'] },
	{ channel: IPC_CHANNELS.NOTCH_SET_INTERACTIVE, args: [true], allowedRoles: ['notch'] },
	{ channel: IPC_CHANNELS.NOTCH_EMPTY, args: [], allowedRoles: ['notch'] },
	{ channel: IPC_CHANNELS.NOTCH_RESIZE, args: [120], allowedRoles: ['notch'] },
	{
		channel: IPC_CHANNELS.NOTCH_SET_HOVER_COPY,
		args: [true],
		allowedRoles: ['notch'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.OPEN_EXTERNAL_URL,
		args: ['https://munkel.app/docs'],
		allowedRoles: ['menu', 'notch'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{ channel: IPC_CHANNELS.NOTCH_SET_PREVIEW_ACTIVE, args: [true], allowedRoles: ['notch'] },
	{ channel: IPC_CHANNELS.START_GITHUB_LOGIN, args: [], allowedRoles: ['menu'] },
	{ channel: IPC_CHANNELS.CANCEL_GITHUB_LOGIN, args: [], allowedRoles: ['menu'] },
	{
		channel: IPC_CHANNELS.CHECK_FOR_UPDATES,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: { ok: true },
		expectedRejectedResult: { ok: false },
	},
	{
		channel: IPC_CHANNELS.INSTALL_UPDATE,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: { ok: true },
		expectedRejectedResult: { ok: false },
	},
	{
		channel: IPC_CHANNELS.CONFIRM_INSTALL_UPDATE,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: { ok: true },
		expectedRejectedResult: { ok: false },
	},
	{
		channel: IPC_CHANNELS.CANCEL_INSTALL_UPDATE,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: { ok: true },
		expectedRejectedResult: { ok: false },
	},
	{
		channel: IPC_CHANNELS.GET_LAUNCH_AT_LOGIN,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.SET_LAUNCH_AT_LOGIN,
		args: [true],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.GET_AUTO_UPDATE_CHECK,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: false,
		expectedRejectedResult: true,
	},
	{
		channel: IPC_CHANNELS.SET_AUTO_UPDATE_CHECK,
		args: [false],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.GET_LAST_PALETTE_TARGET,
		args: [],
		allowedRoles: ['palette'],
		expectedAllowedResult: { channel: 'blue-table-42', member: 'm-1' },
		expectedRejectedResult: { channel: null, member: null },
	},
	{ channel: IPC_CHANNELS.SET_LAST_PALETTE_TARGET, args: [{ channel: 'c', member: null }], allowedRoles: ['palette'] },
	{
		channel: IPC_CHANNELS.GET_PALETTE_HOTKEY,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: 'Ctrl+Alt+M',
		expectedRejectedResult: DEFAULT_PALETTE_HOTKEY,
	},
	{
		channel: IPC_CHANNELS.SET_PALETTE_HOTKEY,
		args: ['Ctrl+Alt+K'],
		allowedRoles: ['menu'],
		expectedAllowedResult: { ok: true, accelerator: 'Ctrl+Alt+K' },
		expectedRejectedResult: { ok: false, accelerator: 'Ctrl+Alt+M', error: 'registration-failed' },
	},
	{
		channel: IPC_CHANNELS.GET_ALLOW_IN_SCREENSHOTS,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.SET_ALLOW_IN_SCREENSHOTS,
		args: [true],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.GET_SHOW_OWN_MESSAGES,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: false,
		expectedRejectedResult: true,
	},
	{
		channel: IPC_CHANNELS.SET_SHOW_OWN_MESSAGES,
		args: [false],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{
		channel: IPC_CHANNELS.GET_DISPLAYS,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: [
			{ id: 1, label: 'Display 1', isPrimary: true },
			{ id: 2, label: 'Display 2', isPrimary: false },
		],
		expectedRejectedResult: [],
	},
	{
		channel: IPC_CHANNELS.GET_PREFERRED_DISPLAY,
		args: [],
		allowedRoles: ['menu'],
		expectedAllowedResult: 2,
		expectedRejectedResult: null,
	},
	{
		channel: IPC_CHANNELS.SET_PREFERRED_DISPLAY,
		args: [2],
		allowedRoles: ['menu'],
		expectedAllowedResult: true,
		expectedRejectedResult: false,
	},
	{ channel: IPC_CHANNELS.SHOW_ABOUT, args: [], allowedRoles: ['menu'] },
];

describe('parseSafeExternalUrl', () => {
	it('accepts valid http and https URLs and normalizes via URL', () => {
		expect(parseSafeExternalUrl('https://munkel.app/docs?a=1#sec')).toBe('https://munkel.app/docs?a=1#sec');
		expect(parseSafeExternalUrl('http://localhost:3000/test')).toBe('http://localhost:3000/test');
	});

	it('rejects non-strings, empty strings, >2048 chars, whitespace, control chars, Bidi/format chars, backslashes, credentials, and unsafe schemes', () => {
		expect(parseSafeExternalUrl(null)).toBeNull();
		expect(parseSafeExternalUrl(123)).toBeNull();
		expect(parseSafeExternalUrl('')).toBeNull();
		expect(parseSafeExternalUrl(`https://munkel.app/${'a'.repeat(2040)}`)).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/a b')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/\n')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/\u0000')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/\u007f')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/\u202eevil')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/\u200b')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app/\u2066')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app\\\\evil')).toBeNull();
		expect(parseSafeExternalUrl('https://munkel.app\\evil')).toBeNull();
		expect(parseSafeExternalUrl('https://user:pass@munkel.app/')).toBeNull();
		expect(parseSafeExternalUrl('https://user@munkel.app/')).toBeNull();
		expect(parseSafeExternalUrl('javascript:alert(1)')).toBeNull();
		expect(parseSafeExternalUrl('file:///C:/Windows/System32/cmd.exe')).toBeNull();
		expect(parseSafeExternalUrl('data:text/html,<script>alert(1)</script>')).toBeNull();
		expect(parseSafeExternalUrl('ms-settings:privacy')).toBeNull();
		expect(parseSafeExternalUrl('not a url')).toBeNull();
	});
});

describe('window-handlers sender matrix', () => {
	const roles: SenderRole[] = ['menu', 'palette', 'notch', 'foreign', 'null'];

	it('registers all 34 window-scoped IPC channels', () => {
		const h = createHarness();
		expect(h.handlers.size).toBe(34);
	});

	it.each(CHANNEL_MATRIX)(
		'enforces sender guard for $channel across all roles and null window state',
		async (entry) => {
			for (const role of roles) {
				const h = createHarness();
				const result = await h.invoke(entry.channel, role, ...entry.args);
				const shouldAllow = entry.allowedRoles.includes(role);
				expect(h.called.get(entry.channel) ?? 0).toBe(shouldAllow ? 1 : 0);
				if (shouldAllow && entry.expectedAllowedResult !== undefined) {
					expect(result).toEqual(entry.expectedAllowedResult);
				}
				if (!shouldAllow && entry.expectedRejectedResult !== undefined) {
					expect(result).toEqual(entry.expectedRejectedResult);
				}
			}

			const nullWindowHarness = createHarness({ nullWindows: true });
			for (const role of roles) {
				const result = await nullWindowHarness.invoke(entry.channel, role, ...entry.args);
				expect(nullWindowHarness.called.get(entry.channel) ?? 0).toBe(0);
				if (entry.expectedRejectedResult !== undefined) {
					expect(result).toEqual(entry.expectedRejectedResult);
				}
			}
		},
	);

	it('enforces HIDE_WINDOW across all roles and null window state', async () => {
		const h = createHarness();
		await h.invoke(IPC_CHANNELS.HIDE_WINDOW, 'menu');
		await h.invoke(IPC_CHANNELS.HIDE_WINDOW, 'palette');
		await h.invoke(IPC_CHANNELS.HIDE_WINDOW, 'notch');
		await h.invoke(IPC_CHANNELS.HIDE_WINDOW, 'foreign');
		await h.invoke(IPC_CHANNELS.HIDE_WINDOW, 'null');
		expect(h.hiddenCalls).toEqual({ menu: 1, palette: 1, notch: 1, foreign: 0 });

		const nullH = createHarness({ nullWindows: true });
		await nullH.invoke(IPC_CHANNELS.HIDE_WINDOW, 'menu');
		expect(nullH.hiddenCalls).toEqual({ menu: 0, palette: 0, notch: 0, foreign: 0 });
	});

	it('returns GET_IS_DEV matching isDev and gates dev-only channels when !isDev', async () => {
		const devHarness = createHarness({ isDev: true });
		expect(await devHarness.invoke(IPC_CHANNELS.GET_IS_DEV, 'menu')).toBe(true);
		expect(await devHarness.invoke(IPC_CHANNELS.GET_IS_DEV, 'foreign')).toBe(true);

		const prodHarness = createHarness({ isDev: false });
		expect(await prodHarness.invoke(IPC_CHANNELS.GET_IS_DEV, 'menu')).toBe(false);
		expect(await prodHarness.invoke(IPC_CHANNELS.GET_IS_DEV, 'foreign')).toBe(false);

		const devChannels = [
			{ channel: IPC_CHANNELS.GET_ALLOW_IN_SCREENSHOTS, args: [] },
			{ channel: IPC_CHANNELS.SET_ALLOW_IN_SCREENSHOTS, args: [true] },
		];

		for (const { channel, args } of devChannels) {
			for (const role of roles) {
				expect(await prodHarness.invoke(channel, role, ...args)).toBe(false);
				expect(prodHarness.called.get(channel) ?? 0).toBe(0);
			}
		}
	});

	it('validates external URLs and handles openExternal errors on OPEN_EXTERNAL_URL', async () => {
		const h = createHarness();
		expect(await h.invoke(IPC_CHANNELS.OPEN_EXTERNAL_URL, 'notch', 'javascript:alert(1)')).toBe(false);
		expect(await h.invoke(IPC_CHANNELS.OPEN_EXTERNAL_URL, 'menu', 'https://munkel.app/\u202e')).toBe(false);
		expect(h.openedUrls).toEqual([]);

		expect(await h.invoke(IPC_CHANNELS.OPEN_EXTERNAL_URL, 'notch', 'https://munkel.app')).toBe(true);
		expect(h.openedUrls).toEqual(['https://munkel.app/']);

		const failing = createHarness({ openExternalError: true });
		expect(await failing.invoke(IPC_CHANNELS.OPEN_EXTERNAL_URL, 'menu', 'https://munkel.app')).toBe(false);
	});

	it('validates displayId against current displays on SET_PREFERRED_DISPLAY', async () => {
		const h = createHarness();
		expect(await h.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, 'menu', null)).toBe(true);
		expect(await h.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, 'menu', 1)).toBe(true);
		expect(await h.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, 'menu', 999)).toBe(false);
		expect(await h.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, 'menu', 1.5)).toBe(false);
		expect(await h.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, 'menu', Number.NaN)).toBe(false);
		expect(await h.invoke(IPC_CHANNELS.SET_PREFERRED_DISPLAY, 'menu', '1')).toBe(false);
		expect(h.preferredDisplaysSet).toEqual([null, 1]);
	});

	it('rejects window IPC calls from subframes (senderFrame !== sender.mainFrame)', async () => {
		const h = createHarness();
		const mainFrame = { routingId: 1 };
		const subFrame = { routingId: 2 };
		const menuSender = h.senderFor('menu');
		(menuSender as unknown as { mainFrame: unknown }).mainFrame = mainFrame;

		const handler = h.handlers.get(IPC_CHANNELS.OPEN_EXTERNAL_URL);
		expect(handler).toBeDefined();
		const ok = await handler!(
			{ sender: menuSender, senderFrame: subFrame } as unknown as IpcMainInvokeEvent,
			'https://munkel.app',
		);
		expect(ok).toBe(false);
		expect(h.openedUrls).toEqual([]);
	});
});
