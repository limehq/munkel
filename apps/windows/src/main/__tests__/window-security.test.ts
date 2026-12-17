import { describe, expect, it } from 'bun:test';
import { EventEmitter } from 'node:events';
import type { BrowserWindow } from 'electron';
import {
	buildRendererCsp,
	hardenWindowNavigation,
	installRendererCsp,
	isAllowedNavigation,
	type SessionCspLike,
} from '../window-security';

describe('isAllowedNavigation', () => {
	it('allows matching http/https dev URLs with identical origin, pathname, search, and hash', () => {
		expect(
			isAllowedNavigation('http://localhost:5173/#/menu', 'http://localhost:5173/#/menu'),
		).toBe(true);
		expect(
			isAllowedNavigation('http://localhost:5173/index.html#/palette', 'http://localhost:5173/index.html#/palette'),
		).toBe(true);
		expect(
			isAllowedNavigation('http://localhost:5173/?v=1#/menu', 'http://localhost:5173/?v=1#/menu'),
		).toBe(true);
	});

	it('rejects mismatched hash routes, paths, query strings, or origins on dev URLs', () => {
		const allowed = 'http://localhost:5173/#/menu';
		expect(isAllowedNavigation('http://localhost:5173/#/palette', allowed)).toBe(false);
		expect(isAllowedNavigation('http://localhost:5173/other#/menu', allowed)).toBe(false);
		expect(isAllowedNavigation('http://localhost:5173/?evil=1#/menu', allowed)).toBe(false);
		expect(isAllowedNavigation('http://localhost:9999/#/menu', allowed)).toBe(false);
		expect(isAllowedNavigation('https://evil.example.com/#/menu', allowed)).toBe(false);
	});

	it('allows equivalent file URLs across Windows file:///C:/... and file://C:\\... forms', () => {
		const winStyle = 'file://C:\\Program Files\\Munkel\\renderer\\index.html#/notch';
		const normalized = 'file:///C:/Program%20Files/Munkel/renderer/index.html#/notch';
		const lowercaseDrive = 'file:///c:/Program%20Files/Munkel/renderer/index.html#/notch';

		if (process.platform === 'win32') {
			expect(isAllowedNavigation(normalized, winStyle)).toBe(true);
			expect(isAllowedNavigation(winStyle, normalized)).toBe(true);
			expect(isAllowedNavigation(lowercaseDrive, normalized)).toBe(true);
		} else {
			expect(
				isAllowedNavigation('file:///opt/munkel/renderer/index.html#/notch', 'file:///opt/munkel/renderer/index.html#/notch'),
			).toBe(true);
		}
	});

	it('rejects remote file hosts, UNC paths, query mismatches, mismatched file paths/hashes, javascript:, data:, and invalid URLs', () => {
		const allowed =
			process.platform === 'win32'
				? 'file:///C:/app/renderer/index.html#/menu'
				: 'file:///app/renderer/index.html#/menu';
		const otherFile =
			process.platform === 'win32'
				? 'file:///C:/app/renderer/other.html#/menu'
				: 'file:///app/renderer/other.html#/menu';
		const otherHash =
			process.platform === 'win32'
				? 'file:///C:/app/renderer/index.html#/palette'
				: 'file:///app/renderer/index.html#/palette';
		const queryMismatch =
			process.platform === 'win32'
				? 'file:///C:/app/renderer/index.html?evil=1#/menu'
				: 'file:///app/renderer/index.html?evil=1#/menu';

		expect(isAllowedNavigation('file://attacker.example/C:/app/renderer/index.html#/menu', allowed)).toBe(false);
		expect(isAllowedNavigation('file:////attacker.example/share/index.html#/menu', allowed)).toBe(false);
		expect(isAllowedNavigation(queryMismatch, allowed)).toBe(false);
		expect(isAllowedNavigation(otherFile, allowed)).toBe(false);
		expect(isAllowedNavigation(otherHash, allowed)).toBe(false);
		expect(isAllowedNavigation('https://example.com/#/menu', allowed)).toBe(false);
		expect(isAllowedNavigation('javascript:alert(1)', allowed)).toBe(false);
		expect(isAllowedNavigation('data:text/html,<h1>x</h1>', allowed)).toBe(false);
		expect(isAllowedNavigation('not a valid url', allowed)).toBe(false);
	});
});

describe('hardenWindowNavigation', () => {
	it('denies window.open and blocks unauthorized will-navigate, will-frame-navigate, and will-redirect while allowing app URL', () => {
		const webContents = new EventEmitter() as EventEmitter & {
			openHandler?: () => { action: string };
			setWindowOpenHandler: (fn: () => { action: string }) => void;
		};
		webContents.setWindowOpenHandler = (fn) => {
			webContents.openHandler = fn;
		};

		const fakeWindow = { webContents } as unknown as BrowserWindow;
		const allowedUrl = 'http://localhost:5173/#/menu';
		hardenWindowNavigation(fakeWindow, allowedUrl);

		expect(webContents.openHandler).toBeDefined();
		expect(webContents.openHandler!()).toEqual({ action: 'deny' });

		for (const eventName of ['will-navigate', 'will-redirect'] as const) {
			let preventedAllowed = false;
			webContents.emit(eventName, { preventDefault: () => { preventedAllowed = true; } }, allowedUrl);
			expect(preventedAllowed).toBe(false);

			for (const badUrl of [
				'https://evil.example.com/',
				'http://localhost:5173/#/palette',
				'http://localhost:5173/?evil=1#/menu',
				'javascript:alert(1)',
			]) {
				let prevented = false;
				webContents.emit(eventName, { preventDefault: () => { prevented = true; } }, badUrl);
				expect(prevented).toBe(true);
			}
		}

		let preventedFrameAllowed = false;
		webContents.emit('will-frame-navigate', {
			url: allowedUrl,
			preventDefault: () => { preventedFrameAllowed = true; },
		});
		expect(preventedFrameAllowed).toBe(false);

		for (const badUrl of [
			'https://evil.example.com/',
			'http://localhost:5173/#/palette',
			'http://localhost:5173/?evil=1#/menu',
			'javascript:alert(1)',
		]) {
			let prevented = false;
			webContents.emit('will-frame-navigate', {
				url: badUrl,
				preventDefault: () => { prevented = true; },
			});
			expect(prevented).toBe(true);
		}
	});
});

describe('buildRendererCsp', () => {
	it('returns strict production CSP when devServerUrl is absent or invalid', () => {
		const expected =
			"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.githubusercontent.com; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'";
		expect(buildRendererCsp()).toBe(expected);
		expect(buildRendererCsp('')).toBe(expected);
		expect(buildRendererCsp('not-a-url')).toBe(expected);
		expect(buildRendererCsp('file:///C:/app/index.html')).toBe(expected);
	});

	it('allows dev server origin and WebSocket HMR origin in dev CSP while preserving strict directives', () => {
		expect(buildRendererCsp('http://localhost:5174/index.html#/menu')).toBe(
			"default-src 'self'; script-src 'self' 'unsafe-inline' http://localhost:5174; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.githubusercontent.com; connect-src 'self' http://localhost:5174 ws://localhost:5174; frame-src 'none'; object-src 'none'; base-uri 'none'",
		);
		expect(buildRendererCsp('https://dev.local:8443/')).toBe(
			"default-src 'self'; script-src 'self' 'unsafe-inline' https://dev.local:8443; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.githubusercontent.com; connect-src 'self' https://dev.local:8443 wss://dev.local:8443; frame-src 'none'; object-src 'none'; base-uri 'none'",
		);
	});
});

describe('installRendererCsp', () => {
	it('registers onHeadersReceived and replaces any existing CSP header casing', () => {
		type Listener = Parameters<SessionCspLike['webRequest']['onHeadersReceived']>[0];
		let registered: Listener | undefined;
		const sessionLike: SessionCspLike = {
			webRequest: {
				onHeadersReceived: (listener) => {
					registered = listener;
				},
			},
		};

		installRendererCsp(sessionLike, 'http://localhost:5174');
		expect(registered).toBeDefined();

		let received: { responseHeaders?: Record<string, string | string[]> } | undefined;
		registered!(
			{
				responseHeaders: {
					'content-security-policy': ["default-src *"],
					'Content-Security-Policy': ["script-src 'unsafe-eval'"],
					'X-Other': ['keep'],
				},
			},
			(response) => {
				received = response;
			},
		);

		expect(received?.responseHeaders).toEqual({
			'X-Other': ['keep'],
			'Content-Security-Policy': [buildRendererCsp('http://localhost:5174')],
		});
	});

	it('sets production CSP even when incoming details have no responseHeaders', () => {
		type Listener = Parameters<SessionCspLike['webRequest']['onHeadersReceived']>[0];
		let registered: Listener | undefined;
		const sessionLike: SessionCspLike = {
			webRequest: {
				onHeadersReceived: (listener) => {
					registered = listener;
				},
			},
		};

		installRendererCsp(sessionLike);

		let received: { responseHeaders?: Record<string, string | string[]> } | undefined;
		registered!({}, (response) => {
			received = response;
		});

		expect(received?.responseHeaders).toEqual({
			'Content-Security-Policy': [buildRendererCsp()],
		});
	});
});

describe('BrowserWindow webPreferences hardening', () => {
	it('sets sandbox: true, contextIsolation: true, and nodeIntegration: false on notch and palette windows', async () => {
		const { createNotchWindow } = await import('../notch-window');
		const { createPaletteWindow } = await import('../palette-window');

		const captured: Array<Electron.BrowserWindowConstructorOptions['webPreferences']> = [];
		const makeFakeWin = () =>
			({
				setContentProtection: () => {},
				setPosition: () => {},
				loadURL: () => {},
				on: () => {},
				isDestroyed: () => false,
				webContents: {
					setWindowOpenHandler: () => {},
					on: () => {},
				},
			}) as unknown as BrowserWindow;

		const deps = {
			screen: {
				getPrimaryDisplay: () => ({ id: 1, workArea: { x: 0, y: 0, width: 1920, height: 1080 } }),
			},
			createWindow: (options: Electron.BrowserWindowConstructorOptions) => {
				captured.push(options.webPreferences);
				return makeFakeWin();
			},
		};

		createNotchWindow(undefined, deps);
		createPaletteWindow(undefined, deps);

		expect(captured).toHaveLength(2);
		for (const prefs of captured) {
			expect(prefs?.contextIsolation).toBe(true);
			expect(prefs?.nodeIntegration).toBe(false);
			expect(prefs?.sandbox).toBe(true);
		}
	});
});
