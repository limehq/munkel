import { afterEach, describe, expect, it } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppProvider } from '../store/app-store';

function createAppElectronApi() {
	return {
		getState: () => Promise.resolve({ identity: { memberId: 'm-1', displayName: 'User' }, circles: [] }),
		hideWindow: () => Promise.resolve(),
		showPalette: () => Promise.resolve(),
		quitApp: () => Promise.resolve(),
		joinCircle: () => Promise.resolve(),
		leaveCircle: () => Promise.resolve(),
		sendChat: () => Promise.resolve({ ok: true }),
		sendImages: () => Promise.resolve({ ok: true }),
		updateProfile: () => Promise.resolve(),
		setPresenceStatus: () => Promise.resolve(),
		setRelayUrl: () => Promise.resolve(),
		startGitHubLogin: () => Promise.resolve(),
		cancelGitHubLogin: () => Promise.resolve(),
		githubLogout: () => Promise.resolve(),
		checkForUpdates: () => Promise.resolve({ ok: true }),
		installUpdate: () => Promise.resolve({ ok: true }),
		confirmInstallUpdate: () => Promise.resolve({ ok: true }),
		cancelInstallUpdate: () => Promise.resolve({ ok: true }),
		getLaunchAtLogin: () => Promise.resolve(false),
		setLaunchAtLogin: () => Promise.resolve(true),
		getAutoUpdateCheck: () => Promise.resolve(true),
		setAutoUpdateCheck: () => Promise.resolve(true),
		getPaletteHotkey: () => Promise.resolve('Ctrl+Shift+M'),
		setPaletteHotkey: () => Promise.resolve({ ok: true, accelerator: 'Ctrl+Shift+M' }),
		isDev: () => Promise.resolve(false),
		getAllowInScreenshots: () => Promise.resolve(false),
		setAllowInScreenshots: () => Promise.resolve(true),
		getShowOwnMessages: () => Promise.resolve(true),
		setShowOwnMessages: () => Promise.resolve(true),
		getDisplays: () => Promise.resolve([]),
		getPreferredDisplay: () => Promise.resolve(null),
		setPreferredDisplay: () => Promise.resolve(true),
		showAbout: () => Promise.resolve(),
		openExternalUrl: () => Promise.resolve({ ok: true }),
		selectImages: () => Promise.resolve(undefined),
		saveClipboardImage: () => Promise.resolve(null),
		discardClipboardImage: () => Promise.resolve(),
		getLastPaletteTarget: () => Promise.resolve({ channel: null, member: null }),
		setLastPaletteTarget: () => Promise.resolve(),
		beginNotchReply: () => Promise.resolve(),
		endNotchReply: () => Promise.resolve(),
		notchSetInteractive: () => Promise.resolve(),
		notchSetHoverCopyActive: () => Promise.resolve(true),
		notchSetPreviewActive: () => Promise.resolve(),
		fetchFullImage: () => Promise.resolve({ ok: false as const, error: 'none' }),
		notchEmpty: () => Promise.resolve(),
		notchResize: () => Promise.resolve(),
		onStateUpdate: () => () => {},
		onGitHubLoginState: () => () => {},
		onUpdateState: () => () => {},
		onRelayError: () => () => {},
		onNotchMessage: () => () => {},
		onNotchShow: () => () => {},
		onNotchHide: () => () => {},
		onNotchUpdate: () => () => {},
		onNotchReopen: () => () => {},
		onNotchCopyHovered: () => () => {},
		onPaletteShow: () => () => {},
		onPaletteHide: () => () => {},
	};
}

describe('App hash routing', () => {
	let tree: ReactTestRenderer | null = null;
	const hadWindow = 'window' in globalThis;
	const originalWindow = (globalThis as { window?: unknown }).window;

	afterEach(async () => {
		if (tree) {
			await act(async () => {
				tree!.unmount();
			});
			tree = null;
		}
		if (hadWindow) {
			(globalThis as { window: unknown }).window = originalWindow;
		} else {
			delete (globalThis as { window?: unknown }).window;
		}
	});

	async function renderRoute(hash: string) {
		(globalThis as { window: unknown }).window = {
			location: { hash },
			electronAPI: createAppElectronApi(),
			addEventListener: () => {},
			removeEventListener: () => {},
			innerWidth: 1200,
			innerHeight: 800,
		};
		const { default: App } = await import(`../App.tsx?hash=${encodeURIComponent(hash || 'empty')}`);
		await act(async () => {
			tree = create(
				<AppProvider>
					<App />
				</AppProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		return tree!;
	}

	it('renders MenuWindow for #/menu and fallback routes', async () => {
		const menuTree = await renderRoute('#/menu');
		expect(menuTree.root.findAllByProps({ className: 'menu-window glass' })).toHaveLength(1);
		await act(async () => {
			tree!.unmount();
		});
		tree = null;

		const defaultTree = await renderRoute('#/unknown');
		expect(defaultTree.root.findAllByProps({ className: 'menu-window glass' })).toHaveLength(1);
	});

	it('renders NotchWidget for #/notch', async () => {
		const notchTree = await renderRoute('#/notch');
		expect(notchTree.root.findAllByProps({ 'data-testid': 'notch-widget' })).toHaveLength(1);
	});

	it('renders PaletteWindow for #/palette', async () => {
		const paletteTree = await renderRoute('#/palette');
		expect(paletteTree.root.findAllByProps({ className: 'palette glass' })).toHaveLength(1);
	});
});
