import { afterEach, describe, expect, it } from 'bun:test';
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserWindow, IpcMainInvokeEvent, NativeImage, WebContents } from 'electron';
import { MAX_MESSAGE_CHARS } from '@munkel/shared-wire/message-limits';
import { IPC_CHANNELS } from '../../shared/ipc-channels';
import { createSessionSenderGuards, registerSessionHandlers } from '../session-handlers';
import type { AppState } from '../session-store';
import type { GitHubLoginService } from '../github-login';
import type { PresenceMonitor } from '../presence-monitor';

const cleanups: Array<() => void> = [];

afterEach(() => {
	while (cleanups.length > 0) {
		cleanups.pop()?.();
	}
});

function createHarness(options?: { clipboardImage?: NativeImage }) {
	const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
	const willQuitListeners: Array<() => void> = [];
	const createdTempDirs = new Set<string>();
	const calls = {
		joinCircle: [] as Array<{ code: string; relayUrl?: string }>,
		leaveCircle: [] as string[],
		sendChat: [] as Array<{ code: string; text: string; to?: string }>,
		sendImages: [] as Array<{ code: string; paths: string[]; caption: string; to?: string }>,
		updateIdentity: [] as Array<{ displayName: string; avatar?: string }>,
		setRelayUrl: [] as Array<{ code: string; relayUrl: string }>,
		fetchFullImage: [] as Array<{ code: string; r2Key: string }>,
		chooseStatus: [] as string[],
		logoutGitHub: 0,
	};

	const menuSender = { id: 'menu-wc' } as unknown as WebContents;
	const paletteSender = { id: 'palette-wc' } as unknown as WebContents;
	const notchSender = { id: 'notch-wc' } as unknown as WebContents;
	const foreignSender = { id: 'foreign-wc' } as unknown as WebContents;

	const menuWindow = { id: 'menu-win' } as unknown as BrowserWindow;
	const paletteWindow = { id: 'palette-win' } as unknown as BrowserWindow;
	const notchWindow = { id: 'notch-win' } as unknown as BrowserWindow;

	const senderMap = new Map<WebContents, BrowserWindow>([
		[menuSender, menuWindow],
		[paletteSender, paletteWindow],
		[notchSender, notchWindow],
	]);

	const windows = {
		getMenuWindow: () => menuWindow,
		getPaletteWindow: () => paletteWindow,
		getNotchWindow: () => notchWindow,
		fromWebContents: (sender: WebContents) => senderMap.get(sender) ?? null,
	};

	const appState = {
		joinCircle: async (code: string, relayUrl?: string) => {
			calls.joinCircle.push({ code, relayUrl });
		},
		leaveCircle: async (code: string) => {
			calls.leaveCircle.push(code);
		},
		sendChat: async (code: string, text: string, to?: string) => {
			calls.sendChat.push({ code, text, to });
			return { ok: true };
		},
		sendImages: async (code: string, paths: string[], caption: string, to?: string) => {
			calls.sendImages.push({ code, paths, caption, to });
			return { ok: true };
		},
		updateIdentity: (next: { displayName: string; avatar?: string }) => {
			calls.updateIdentity.push(next);
		},
		setRelayUrl: async (code: string, relayUrl: string) => {
			calls.setRelayUrl.push({ code, relayUrl });
		},
		getState: () => ({
			identity: {
				memberId: 'm-1',
				displayName: 'User',
				presenceStatus: 'online' as const,
				effectiveStatus: 'online' as const,
			},
			circles: [],
		}),
		fetchFullImage: async (code: string, r2Key: string) => {
			calls.fetchFullImage.push({ code, r2Key });
			return { ok: true as const, data: new Uint8Array([1, 2, 3]), mime: 'image/avif' };
		},
	} as unknown as AppState;

	const githubLoginService = {
		logoutGitHub: () => {
			calls.logoutGitHub += 1;
		},
	} as unknown as GitHubLoginService;

	const presenceMonitor = {
		chooseStatus: (status: string) => {
			calls.chooseStatus.push(status);
		},
	} as unknown as PresenceMonitor;

	const defaultClipboardImage = {
		isEmpty: () => true,
		getSize: () => ({ width: 0, height: 0 }),
		toPNG: () => new Uint8Array(),
	} as unknown as NativeImage;

	registerSessionHandlers(appState, githubLoginService, presenceMonitor, {
		windows,
		ipcMain: {
			handle: (channel, listener) => {
				handlers.set(channel, listener as (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown);
			},
		},
		app: {
			on: (_event, listener) => {
				willQuitListeners.push(listener);
			},
		},
		dialog: {
			showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
		},
		clipboard: {
			readImage: () => options?.clipboardImage ?? defaultClipboardImage,
		},
	});

	cleanups.push(() => {
		for (const listener of willQuitListeners) {
			listener();
		}
		for (const dir of createdTempDirs) {
			fs.rmSync(dir, { recursive: true, force: true });
		}
	});

	const invoke = async (channel: string, sender: WebContents, ...args: unknown[]) => {
		const handler = handlers.get(channel);
		if (!handler) throw new Error(`Missing handler for ${channel}`);
		const result = await handler({ sender } as IpcMainInvokeEvent, ...args);
		if (channel === IPC_CHANNELS.SAVE_CLIPBOARD_IMAGE && typeof result === 'string') {
			createdTempDirs.add(path.dirname(result));
		}
		return result;
	};

	return {
		calls,
		handlers,
		menuSender,
		paletteSender,
		notchSender,
		foreignSender,
		windows,
		invoke,
	};
}

describe('createSessionSenderGuards', () => {
	it('handles null windows without matching an unknown/null BrowserWindow', () => {
		const unknownSender = { id: 'unknown' } as unknown as WebContents;
		const guards = createSessionSenderGuards({
			getMenuWindow: () => null,
			getPaletteWindow: () => null,
			getNotchWindow: () => null,
			fromWebContents: () => null,
		});
		expect(guards.isMenuSender(unknownSender)).toBe(false);
		expect(guards.isImagePasteSender(unknownSender)).toBe(false);
		expect(guards.isAppWindowSender(unknownSender)).toBe(false);
	});
});

describe('session-handlers sender guards & validation', () => {
	it('restricts menu-only channels to menuWindow', async () => {
		const h = createHarness();
		const nonMenu = [h.paletteSender, h.notchSender, h.foreignSender];

		for (const sender of nonMenu) {
			await h.invoke(IPC_CHANNELS.JOIN_CIRCLE, sender, 'blue-table-42', 'wss://relay.munkel.app');
			await h.invoke(IPC_CHANNELS.LEAVE_CIRCLE, sender, 'blue-table-42');
			await h.invoke(IPC_CHANNELS.UPDATE_PROFILE, sender, 'Eve');
			await h.invoke(IPC_CHANNELS.SET_PRESENCE_STATUS, sender, 'dnd');
			await h.invoke(IPC_CHANNELS.SET_RELAY_URL, sender, 'blue-table-42', 'wss://relay.munkel.app');
			await h.invoke(IPC_CHANNELS.GITHUB_LOGOUT, sender);
		}

		expect(h.calls.joinCircle).toHaveLength(0);
		expect(h.calls.leaveCircle).toHaveLength(0);
		expect(h.calls.updateIdentity).toHaveLength(0);
		expect(h.calls.chooseStatus).toHaveLength(0);
		expect(h.calls.setRelayUrl).toHaveLength(0);
		expect(h.calls.logoutGitHub).toBe(0);

		await h.invoke(IPC_CHANNELS.JOIN_CIRCLE, h.menuSender, 'blue-table-42', 'wss://relay.munkel.app');
		await h.invoke(IPC_CHANNELS.LEAVE_CIRCLE, h.menuSender, 'blue-table-42');
		await h.invoke(IPC_CHANNELS.UPDATE_PROFILE, h.menuSender, 'Alice');
		await h.invoke(IPC_CHANNELS.SET_PRESENCE_STATUS, h.menuSender, 'away');
		await h.invoke(IPC_CHANNELS.SET_RELAY_URL, h.menuSender, 'blue-table-42', 'wss://relay.munkel.app');
		await h.invoke(IPC_CHANNELS.GITHUB_LOGOUT, h.menuSender);

		expect(h.calls.joinCircle).toHaveLength(1);
		expect(h.calls.leaveCircle).toHaveLength(1);
		expect(h.calls.updateIdentity).toEqual([{ displayName: 'Alice' }]);
		expect(h.calls.chooseStatus).toEqual(['away']);
		expect(h.calls.setRelayUrl).toHaveLength(1);
		expect(h.calls.logoutGitHub).toBe(1);
	});

	it('restricts SELECT_IMAGES, SEND_IMAGES, SAVE_CLIPBOARD_IMAGE, and DISCARD_CLIPBOARD_IMAGE to menuWindow and paletteWindow', async () => {
		const h = createHarness();

		for (const sender of [h.notchSender, h.foreignSender]) {
			expect(await h.invoke(IPC_CHANNELS.SELECT_IMAGES, sender)).toBeUndefined();
			expect(await h.invoke(IPC_CHANNELS.SAVE_CLIPBOARD_IMAGE, sender)).toBeNull();
			expect(await h.invoke(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, sender, '/tmp/munkel-clipboard-1.png')).toBe(false);
			expect(await h.invoke(IPC_CHANNELS.SEND_IMAGES, sender, 'blue-table-42', ['a.png'], 'hi')).toEqual({
				ok: false,
				error: 'Not allowed from this window',
			});
		}
		expect(h.calls.sendImages).toHaveLength(0);

		expect(await h.invoke(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, h.menuSender, 123)).toBe(false);
		expect(await h.invoke(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, h.paletteSender, '/tmp/unowned.png')).toBe(false);
		expect(await h.invoke(IPC_CHANNELS.SEND_IMAGES, h.menuSender, 'blue-table-42', ['C:/tmp/a.png'], 'hi')).toEqual({
			ok: true,
		});
		expect(await h.invoke(IPC_CHANNELS.SEND_IMAGES, h.paletteSender, 'blue-table-42', ['C:/tmp/b.png'], 'yo')).toEqual({
			ok: true,
		});
		expect(h.calls.sendImages).toHaveLength(2);
	});

	it('saves a clipboard image and deletes it on authorized DISCARD_CLIPBOARD_IMAGE roundtrip', async () => {
		const fakeImage = {
			isEmpty: () => false,
			getSize: () => ({ width: 2, height: 2 }),
			toPNG: () => new Uint8Array([137, 80, 78, 71]),
		} as unknown as NativeImage;
		const h = createHarness({ clipboardImage: fakeImage });

		const savedPath = await h.invoke(IPC_CHANNELS.SAVE_CLIPBOARD_IMAGE, h.menuSender);
		expect(typeof savedPath).toBe('string');
		expect(fs.existsSync(savedPath as string)).toBe(true);

		const discarded = await h.invoke(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, h.paletteSender, savedPath);
		expect(discarded).toBe(true);
		expect(fs.existsSync(savedPath as string)).toBe(false);

		const secondDiscard = await h.invoke(IPC_CHANNELS.DISCARD_CLIPBOARD_IMAGE, h.menuSender, savedPath);
		expect(secondDiscard).toBe(false);
	});

	it('allows FETCH_FULL_IMAGE from menu, palette, and notch windows while rejecting foreign senders', async () => {
		const h = createHarness();

		expect(await h.invoke(IPC_CHANNELS.FETCH_FULL_IMAGE, h.foreignSender, 'blue-table-42', 'keyabcd123456789')).toEqual({
			ok: false,
			error: 'Not allowed from this window',
		});
		expect(h.calls.fetchFullImage).toHaveLength(0);

		for (const sender of [h.menuSender, h.paletteSender, h.notchSender]) {
			const res = await h.invoke(IPC_CHANNELS.FETCH_FULL_IMAGE, sender, 'blue-table-42', 'keyabcd123456789');
			expect(res).toEqual({ ok: true, data: 'AQID', mime: 'image/avif' });
		}
		expect(h.calls.fetchFullImage).toHaveLength(3);
	});

	it('allows SEND_CHAT and GET_STATE from menu, palette, and notch windows while rejecting foreign and null senders', async () => {
		const h = createHarness();
		const nullSender = { id: 'null-wc' } as unknown as WebContents;

		for (const sender of [h.foreignSender, nullSender]) {
			expect(await h.invoke(IPC_CHANNELS.SEND_CHAT, sender, 'blue-table-42', 'hi')).toEqual({
				ok: false,
				error: 'Not allowed from this window',
			});
			await expect(h.invoke(IPC_CHANNELS.GET_STATE, sender)).rejects.toThrow('Not allowed from this window');
		}
		expect(h.calls.sendChat).toHaveLength(0);

		for (const sender of [h.menuSender, h.paletteSender, h.notchSender]) {
			expect(await h.invoke(IPC_CHANNELS.SEND_CHAT, sender, 'blue-table-42', 'hi')).toEqual({ ok: true });
			const state = (await h.invoke(IPC_CHANNELS.GET_STATE, sender)) as { identity: { memberId: string } };
			expect(state.identity.memberId).toBe('m-1');
		}
		expect(h.calls.sendChat).toHaveLength(3);
	});

	it('clamps UPDATE_PROFILE displayName and enforces avatar type and 32 KiB cap', async () => {
		const h = createHarness();

		await h.invoke(IPC_CHANNELS.UPDATE_PROFILE, h.menuSender, 12345);
		await h.invoke(IPC_CHANNELS.UPDATE_PROFILE, h.menuSender, 'Alice', 999);
		await h.invoke(IPC_CHANNELS.UPDATE_PROFILE, h.menuSender, 'Alice', 'a'.repeat(32 * 1024 + 1));
		expect(h.calls.updateIdentity).toHaveLength(0);

		const longName = 'x'.repeat(MAX_MESSAGE_CHARS + 50);
		const validAvatar = 'a'.repeat(32 * 1024);
		await h.invoke(IPC_CHANNELS.UPDATE_PROFILE, h.menuSender, longName, validAvatar);

		expect(h.calls.updateIdentity).toHaveLength(1);
		expect(h.calls.updateIdentity[0].displayName.length).toBe(MAX_MESSAGE_CHARS);
		expect(h.calls.updateIdentity[0].avatar).toBe(validAvatar);
	});

	it('validates SET_PRESENCE_STATUS at runtime before forwarding', async () => {
		const h = createHarness();

		for (const badStatus of ['offline', 'busy', 123, null, undefined, {}]) {
			await h.invoke(IPC_CHANNELS.SET_PRESENCE_STATUS, h.menuSender, badStatus);
		}
		expect(h.calls.chooseStatus).toHaveLength(0);

		for (const goodStatus of ['online', 'dnd', 'away']) {
			await h.invoke(IPC_CHANNELS.SET_PRESENCE_STATUS, h.menuSender, goodStatus);
		}
		expect(h.calls.chooseStatus).toEqual(['online', 'dnd', 'away']);
	});

	it('rejects UNC, device, and relative image paths and non-string arguments on SEND_IMAGES / SEND_CHAT / FETCH_FULL_IMAGE', async () => {
		const h = createHarness();

		for (const badPath of [
			'\\\\evil.example\\share\\a.png',
			'//evil.example/share/a.png',
			'\\\\.\\pipe\\a.png',
			'relative.png',
		]) {
			expect(await h.invoke(IPC_CHANNELS.SEND_IMAGES, h.menuSender, 'blue-table-42', [badPath], 'hi')).toEqual({
				ok: false,
				error: 'Invalid image path',
			});
		}
		expect(await h.invoke(IPC_CHANNELS.SEND_IMAGES, h.menuSender, 123, ['C:/tmp/a.png'], 'hi')).toEqual({
			ok: false,
			error: 'Invalid arguments',
		});
		expect(await h.invoke(IPC_CHANNELS.SEND_CHAT, h.menuSender, 'blue-table-42', 123)).toEqual({
			ok: false,
			error: 'Invalid arguments',
		});
		expect(await h.invoke(IPC_CHANNELS.FETCH_FULL_IMAGE, h.menuSender, 'blue-table-42', 123)).toEqual({
			ok: false,
			error: 'Invalid arguments',
		});
		expect(h.calls.sendImages).toHaveLength(0);
		expect(h.calls.sendChat).toHaveLength(0);
		expect(h.calls.fetchFullImage).toHaveLength(0);
	});

	it('rejects IPC calls from subframes (senderFrame !== sender.mainFrame)', async () => {
		const h = createHarness();
		const mainFrame = { routingId: 1 };
		const subFrame = { routingId: 2 };
		(h.menuSender as unknown as { mainFrame: unknown }).mainFrame = mainFrame;

		const handler = h.handlers.get(IPC_CHANNELS.SEND_CHAT);
		expect(handler).toBeDefined();
		const result = await handler!(
			{ sender: h.menuSender, senderFrame: subFrame } as unknown as IpcMainInvokeEvent,
			'blue-table-42',
			'from-iframe',
		);
		expect(result).toEqual({ ok: false, error: 'Not allowed from this window' });
		expect(h.calls.sendChat).toHaveLength(0);
	});
});
