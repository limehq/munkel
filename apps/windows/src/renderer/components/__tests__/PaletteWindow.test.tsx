import { describe, expect, it, beforeEach, afterEach, spyOn } from 'bun:test';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { AppProvider } from '../../store/app-store';
import PaletteWindow from '../PaletteWindow';
import type { LastPaletteTarget, StateUpdate } from '../../../shared/types';

// Minimal electronAPI surface PaletteWindow (and the app-store it drives)
// touches. Kept separate from MenuWindow's/NotchWidget's mocks so this file
// states its own dependency surface explicitly.
function createMockElectronApi(initialState: StateUpdate) {
	let paletteHideCb: (() => void) | null = null;

	return {
		getState: () => Promise.resolve(initialState),
		hideWindow: () => Promise.resolve(),
		sendChat: (_code: string, _text: string, _to?: string) => Promise.resolve({ ok: true }),
		sendImages: (_code: string, _paths: string[], _caption: string, _to?: string) =>
			Promise.resolve({ ok: true }),
		selectImages: () => Promise.resolve(undefined as string[] | undefined),
		saveClipboardImage: () => Promise.resolve(null as string | null),
		discardClipboardImage: (_filePath: string) => Promise.resolve(),
		openExternalUrl: (_url: string) => Promise.resolve({ ok: true }),
		getShowOwnMessages: () => Promise.resolve(true),
		setShowOwnMessages: (_enabled: boolean) => Promise.resolve(true),
		getDisplays: () => Promise.resolve([]),
		getPreferredDisplay: () => Promise.resolve(null as number | null),
		setPreferredDisplay: (_displayId: number | null) => Promise.resolve(true),
		showAbout: () => Promise.resolve(),
		getLastPaletteTarget: () => Promise.resolve({ channel: null, member: null } as LastPaletteTarget),
		setLastPaletteTarget: (_target: LastPaletteTarget) => Promise.resolve(),
		onPaletteShow: (_cb: unknown) => () => {},
		onPaletteHide: (cb: () => void) => {
			paletteHideCb = cb;
			return () => {
				paletteHideCb = null;
			};
		},
		onStateUpdate: (_cb: unknown) => () => {},
		onGitHubLoginState: (_cb: unknown) => () => {},
		onUpdateState: (_cb: unknown) => () => {},
		onNotchMessage: (_cb: unknown) => () => {},
		onRelayError: (_cb: unknown) => () => {},
		onNotchShow: (_cb: unknown) => () => {},
		onNotchHide: (_cb: unknown) => () => {},
		onNotchUpdate: (_cb: unknown) => () => {},
		onNotchReopen: (_cb: unknown) => () => {},

		simulatePaletteHide: () => paletteHideCb?.(),
	};
}

function makeState(circles: StateUpdate['circles']): StateUpdate {
	return {
		identity: { memberId: 'test-member', displayName: 'Test User' },
		circles,
	};
}

const mountedRoots = new Set<ReturnType<typeof create>>();

function mountTree(element: React.ReactElement) {
	const root = create(element);
	mountedRoots.add(root);
	const originalUnmount = root.unmount.bind(root);
	root.unmount = () => {
		mountedRoots.delete(root);
		originalUnmount();
	};
	return root;
}

afterEach(async () => {
	for (const root of [...mountedRoots]) {
		await act(async () => {
			root.unmount();
		});
	}
	mountedRoots.clear();
});

describe('PaletteWindow clipboard image paste (Plan 12 P3.4)', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;

	beforeEach(() => {
		electronApi = createMockElectronApi(
			makeState([
				{
					code: 'blue-table-42',
					groupId: 'group-1',
					isConnected: true,
					members: [],
					relayUrl: 'wss://relay.example',
				},
			]),
		);
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = { electronAPI: electronApi };
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
	});

	async function renderPaletteAtCompose() {
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = mountTree(
				<AppProvider>
					<PaletteWindow />
				</AppProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		// Select the first recipient row to reach the compose (message) view.
		await act(async () => {
			root!.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
		});
		return root!;
	}

	function messageInput(root: ReturnType<typeof create>) {
		// The placeholder text changes once images are attached ("Caption N
		// image(s)…"), so key off the stable className instead — the compose
		// row only ever has one `frosted-field` input.
		return root.root.findByProps({ className: 'frosted-field' });
	}

	it('attaches the clipboard image and suppresses default paste when the clipboard holds an image', async () => {
		electronApi.saveClipboardImage = () => Promise.resolve('C:\\temp\\munkel-clipboard-1.png');
		const sendImagesSpy = spyOn(electronApi, 'sendImages');
		const root = await renderPaletteAtCompose();

		let prevented = false;
		await act(async () => {
			messageInput(root).props.onPaste({
				clipboardData: { types: ['image/png', 'Files'], getData: () => '' },
				preventDefault: () => {
					prevented = true;
				},
			});
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(prevented).toBe(true);
		const chip = root.root.findByProps({ className: 'image-attachment-chip' });
		expect(chip).toBeDefined();

		const sendButton = root.root.findByProps({ title: 'Send' });
		await act(async () => {
			sendButton.props.onClick();
			await Promise.resolve();
		});

		expect(sendImagesSpy).toHaveBeenCalledTimes(1);
		expect(sendImagesSpy.mock.calls[0]?.[1]).toEqual(['C:\\temp\\munkel-clipboard-1.png']);
	});

	it('leaves normal text paste untouched when the clipboard has no image', async () => {
		const saveClipboardImageSpy = spyOn(electronApi, 'saveClipboardImage');
		const root = await renderPaletteAtCompose();

		let prevented = false;
		await act(async () => {
			messageInput(root).props.onPaste({
				clipboardData: { types: ['text/plain'] },
				preventDefault: () => {
					prevented = true;
				},
			});
			await Promise.resolve();
		});

		expect(prevented).toBe(false);
		expect(saveClipboardImageSpy).toHaveBeenCalledTimes(0);
		expect(root.root.findAllByProps({ className: 'image-attachment-chip' }).length).toBe(0);
	});

	it('falls back to inserting the clipboard text when the image fetch returns null after preventDefault', async () => {
		// Mixed-content clipboard (image type detected) but the main process
		// rejects the image (sender guard / pixel cap / save failure).
		// preventDefault already ran, so the handler must insert the text
		// manually instead of silently swallowing the paste.
		electronApi.saveClipboardImage = () => Promise.resolve(null);
		const root = await renderPaletteAtCompose();

		await act(async () => {
			messageInput(root).props.onPaste({
				clipboardData: {
					types: ['image/png', 'text/plain'],
					getData: (type: string) => (type === 'text/plain' ? 'pasted text' : ''),
				},
				preventDefault: () => {},
			});
			await Promise.resolve();
			await Promise.resolve();
		});

		expect(messageInput(root).props.value).toBe('pasted text');
		expect(root.root.findAllByProps({ className: 'image-attachment-chip' }).length).toBe(0);
	});

	it('does not attach or call saveClipboardImage once the 8-image cap is reached', async () => {
		electronApi.selectImages = () =>
			Promise.resolve([
				'a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png', 'g.png', 'h.png',
			]);
		const saveClipboardImageSpy = spyOn(electronApi, 'saveClipboardImage');
		const root = await renderPaletteAtCompose();

		const attachButton = root.root.findByProps({ title: 'Attach images' });
		await act(async () => {
			attachButton.props.onClick();
			await Promise.resolve();
			await Promise.resolve();
		});
		expect(root.root.findAllByProps({ className: 'image-attachment-chip' }).length).toBe(8);

		await act(async () => {
			messageInput(root).props.onPaste({
				clipboardData: { types: ['image/png'], getData: () => '' },
				preventDefault: () => {},
			});
			await Promise.resolve();
		});

		expect(saveClipboardImageSpy).toHaveBeenCalledTimes(0);
	});
});

describe('PaletteWindow remembered target (issue #125)', () => {
	const circles: StateUpdate['circles'] = [
		{
			code: 'blue-table-42',
			groupId: 'group-1',
			isConnected: true,
			members: [{ memberId: 'a1', displayName: 'Alice' }],
			relayUrl: 'wss://relay.example',
		},
		{
			code: 'red-door-7',
			groupId: 'group-2',
			isConnected: true,
			members: [{ memberId: 'c1', displayName: 'Carol' }],
			relayUrl: 'wss://relay.example',
		},
	];

	let electronApi: ReturnType<typeof createMockElectronApi>;
	let showCallback: (() => void) | null;

	beforeEach(() => {
		showCallback = null;
		electronApi = createMockElectronApi(makeState(circles));
		electronApi.onPaletteShow = (cb: () => void) => {
			showCallback = cb;
			return () => {};
		};
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = { electronAPI: electronApi };
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
	});

	async function flush() {
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	}

	async function renderPalette(remembered: LastPaletteTarget) {
		electronApi.getLastPaletteTarget = () => Promise.resolve(remembered);
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = mountTree(
				<AppProvider>
					<PaletteWindow />
				</AppProvider>,
			);
			await flush();
		});
		return root!;
	}

	function selectedLabel(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'recipient-row selected' }).findByProps({ className: 'recipient-label' }).props.children;
	}

	function searchInput(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'frosted-field' });
	}

	it('preselects the remembered member when the palette opens', async () => {
		const root = await renderPalette({ channel: 'red-door-7', member: 'c1' });

		expect(selectedLabel(root)).toBe('Carol');
	});

	it('preselects the Everyone row when the remembered member is null', async () => {
		const root = await renderPalette({ channel: 'red-door-7', member: null });

		expect(selectedLabel(root)).toBe('Everyone in red-door-7');
	});

	it('falls back to the first row when nothing was remembered', async () => {
		const root = await renderPalette({ channel: null, member: null });

		expect(selectedLabel(root)).toBe('Everyone in blue-table-42');
	});

	it('persists the target on every arrow key navigation', async () => {
		const setSpy = spyOn(electronApi, 'setLastPaletteTarget');
		const root = await renderPalette({ channel: null, member: null });

		await act(async () => {
			searchInput(root).props.onKeyDown({ key: 'ArrowDown', preventDefault: () => {} });
			await flush();
		});

		expect(setSpy).toHaveBeenLastCalledWith({ channel: 'blue-table-42', member: 'a1' });
	});

	it('persists the target when a row is clicked', async () => {
		const setSpy = spyOn(electronApi, 'setLastPaletteTarget');
		const root = await renderPalette({ channel: null, member: null });

		const carolRow = root.root.findAllByProps({ className: 'recipient-row ' }).find(
			(row) => row.findByProps({ className: 'recipient-label' }).props.children === 'Carol',
		);
		await act(async () => {
			carolRow!.props.onClick();
			await flush();
		});

		expect(setSpy).toHaveBeenLastCalledWith({ channel: 'red-door-7', member: 'c1' });
	});

	it('persists an Everyone target as a null member', async () => {
		const setSpy = spyOn(electronApi, 'setLastPaletteTarget');
		const root = await renderPalette({ channel: 'red-door-7', member: 'c1' });

		await act(async () => {
			searchInput(root).props.onKeyDown({ key: 'ArrowUp', preventDefault: () => {} });
			await flush();
		});

		expect(setSpy).toHaveBeenLastCalledWith({ channel: 'red-door-7', member: null });
		for (let press = 0; press < 2; press++) {
			await act(async () => {
				searchInput(root).props.onKeyDown({ key: 'ArrowUp', preventDefault: () => {} });
				await flush();
			});
		}

		expect(setSpy).toHaveBeenLastCalledWith({ channel: 'blue-table-42', member: null });
	});

	it('re-resolves the selection from the remembered target on every reopen', async () => {
		const root = await renderPalette({ channel: null, member: null });

		await act(async () => {
			searchInput(root).props.onKeyDown({ key: 'ArrowDown', preventDefault: () => {} });
			await flush();
		});
		expect(selectedLabel(root)).toBe('Alice');

		await act(async () => {
			showCallback?.();
			await flush();
		});

		expect(selectedLabel(root)).toBe('Alice');
	});
});

describe('PaletteWindow selection persistence and reopen (issue #125 review)', () => {
	const circles: StateUpdate['circles'] = [
		{
			code: 'blue-table-42',
			groupId: 'group-1',
			isConnected: true,
			members: [{ memberId: 'a1', displayName: 'Alice' }],
			relayUrl: 'wss://relay.example',
		},
		{
			code: 'red-door-7',
			groupId: 'group-2',
			isConnected: true,
			members: [{ memberId: 'c1', displayName: 'Carol' }],
			relayUrl: 'wss://relay.example',
		},
	];

	let electronApi: ReturnType<typeof createMockElectronApi>;
	let showCallback: (() => void) | null;
	let stateCallback: ((update: StateUpdate) => void) | null;

	beforeEach(() => {
		showCallback = null;
		stateCallback = null;
		electronApi = createMockElectronApi(makeState(circles));
		electronApi.onPaletteShow = (cb: () => void) => {
			showCallback = cb;
			return () => {};
		};
		electronApi.onStateUpdate = (cb: (update: StateUpdate) => void) => {
			stateCallback = cb;
			return () => {};
		};
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = { electronAPI: electronApi };
	});

	afterEach(() => {
		delete (globalThis as unknown as { window?: unknown }).window;
	});

	async function flush() {
		await Promise.resolve();
		await Promise.resolve();
		await Promise.resolve();
	}

	async function renderPalette(remembered: LastPaletteTarget) {
		electronApi.getLastPaletteTarget = () => Promise.resolve(remembered);
		let root: ReturnType<typeof create>;
		await act(async () => {
			root = mountTree(
				<AppProvider>
					<PaletteWindow />
				</AppProvider>,
			);
			await flush();
		});
		return root!;
	}

	function selectedLabel(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'recipient-row selected' }).findByProps({ className: 'recipient-label' }).props.children;
	}

	function searchInput(root: ReturnType<typeof create>) {
		return root.root.findByProps({ className: 'frosted-field' });
	}

	function rowFor(root: ReturnType<typeof create>, label: string) {
		return root.root.findAllByProps({ className: 'recipient-row ' }).find(
			(row) => row.findByProps({ className: 'recipient-label' }).props.children === label,
		)!;
	}

	it('Enter persists the highlighted target', async () => {
		const setSpy = spyOn(electronApi, 'setLastPaletteTarget');
		const root = await renderPalette({ channel: 'red-door-7', member: 'c1' });

		await act(async () => {
			searchInput(root).props.onKeyDown({ key: 'Enter', preventDefault: () => {} });
			await flush();
		});

		expect(setSpy).toHaveBeenLastCalledWith({ channel: 'red-door-7', member: 'c1' });
	});

	it('mouse hover does not persist the target', async () => {
		const setSpy = spyOn(electronApi, 'setLastPaletteTarget');
		const root = await renderPalette({ channel: null, member: null });

		await act(async () => {
			rowFor(root, 'Carol').props.onMouseEnter();
			await flush();
		});

		expect(setSpy).not.toHaveBeenCalled();
	});

	it('a recipients update does not reset a hover highlight during the same open', async () => {
		const root = await renderPalette({ channel: null, member: null });

		await act(async () => {
			rowFor(root, 'Carol').props.onMouseEnter();
			await flush();
		});
		await act(async () => {
			stateCallback?.(makeState(circles.map((c) => ({ ...c, members: [...c.members] }))));
			await flush();
		});

		expect(selectedLabel(root)).toBe('Carol');
	});

	it('recomputes the preselection on every open, discarding hover from the previous open', async () => {
		const root = await renderPalette({ channel: null, member: null });

		await act(async () => {
			searchInput(root).props.onKeyDown({ key: 'ArrowDown', preventDefault: () => {} });
			await flush();
		});
		await act(async () => {
			rowFor(root, 'Carol').props.onMouseEnter();
			await flush();
		});
		await act(async () => {
			showCallback?.();
			await flush();
		});
		expect(selectedLabel(root)).toBe('Alice');

		await act(async () => {
			showCallback?.();
			await flush();
		});
		expect(selectedLabel(root)).toBe('Alice');
	});
});

describe('PaletteWindow M3 parity and hardening', () => {
	let electronApi: ReturnType<typeof createMockElectronApi>;
	let root: ReturnType<typeof create> | undefined;

	beforeEach(() => {
		electronApi = createMockElectronApi({
			identity: { memberId: 'self-id', displayName: 'Self User' },
			circles: [
				{
					code: 'blue-table-42',
					groupId: 'group-1',
					isConnected: true,
					members: [
						{ memberId: 'self-id', displayName: 'Self User', joinedAt: '2026-01-01T00:00:00.000Z' },
						{
							memberId: 'peer-named',
							displayName: 'Bob',
							avatarURL: 'https://avatars.githubusercontent.com/u/583231?v=4',
							status: 'dnd',
							joinedAt: '2026-01-01T00:00:00.000Z',
						},
						{
							memberId: '12345678-dead-beef-0000',
							status: 'away',
							joinedAt: '2026-01-01T00:00:00.000Z',
						},
					],
					relayUrl: 'wss://relay.example',
				},
			],
		});
		(globalThis as unknown as { window: { electronAPI: typeof electronApi } }).window = { electronAPI: electronApi };
	});

	afterEach(async () => {
		if (root) {
			await act(async () => {
				root!.unmount();
			});
			root = undefined;
		}
		delete (globalThis as unknown as { window?: unknown }).window;
	});

	async function renderPalette() {
		await act(async () => {
			root = mountTree(
				<AppProvider>
					<PaletteWindow />
				</AppProvider>,
			);
			await Promise.resolve();
			await Promise.resolve();
		});
		return root!;
	}

	it('L3: excludes self, resolves memberLabel via displayName or 8-char memberId prefix, and forwards status and imageURL', async () => {
		const view = await renderPalette();
		const labels = view.root
			.findAllByProps({ className: 'recipient-label' })
			.map((node) => node.props.children);

		expect(labels).toEqual(['Everyone in blue-table-42', 'Bob', '12345678']);

		const avatars = view.root.findAll((node) => typeof node.props.status === 'string');
		expect(avatars.map((a) => a.props.status)).toEqual(['dnd', 'away']);
		expect(avatars[0]!.props.imageURL).toBe('https://avatars.githubusercontent.com/u/583231?v=4');
	});

	it('M2: clamps compose message text at 2048 characters and sets maxLength=2048', async () => {
		const view = await renderPalette();
		await act(async () => {
			view.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
		});
		const input = () => view.root.findByProps({ className: 'frosted-field' });
		expect(input().props.maxLength).toBe(2048);

		await act(async () => {
			input().props.onChange({ target: { value: 'm'.repeat(2500) } });
		});
		expect(input().props.value).toHaveLength(2048);
	});

	it('M3: clearCompose clears target, draft, attachments, and error on Back, Escape, and onPaletteHide', async () => {
		electronApi.selectImages = () => Promise.resolve(['C:\\temp\\a.png']);
		electronApi.sendChat = () => Promise.resolve({ ok: false, error: 'Offline' });
		const view = await renderPalette();

		const enterComposeWithDraft = async () => {
			await act(async () => {
				view.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
			});
			await act(async () => {
				view.root.findByProps({ className: 'frosted-field' }).props.onChange({ target: { value: 'draft' } });
			});
		};

		await enterComposeWithDraft();
		await act(async () => {
			view.root.findByProps({ title: 'Send' }).props.onClick();
			await Promise.resolve();
		});
		expect(view.root.findByProps({ className: 'compose-error' }).props.children).toBe('Offline');
		await act(async () => {
			view.root.findByProps({ title: 'Back' }).props.onClick();
		});
		expect(view.root.findAllByProps({ className: 'compose-row' })).toHaveLength(0);

		await enterComposeWithDraft();
		await act(async () => {
			view.root.findByProps({ className: 'frosted-field' }).props.onKeyDown({ key: 'Escape' });
		});
		expect(view.root.findAllByProps({ className: 'compose-row' })).toHaveLength(0);

		await enterComposeWithDraft();
		await act(async () => {
			view.root.findByProps({ title: 'Attach images' }).props.onClick();
			await Promise.resolve();
		});
		expect(view.root.findAllByProps({ className: 'image-attachment-chip' })).toHaveLength(1);
		await act(async () => {
			electronApi.simulatePaletteHide();
		});
		expect(view.root.findAllByProps({ className: 'compose-row' })).toHaveLength(0);
		await act(async () => {
			view.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
		});
		expect(view.root.findByProps({ className: 'frosted-field' }).props.value).toBe('');
		expect(view.root.findAllByProps({ className: 'image-attachment-chip' })).toHaveLength(0);
	});

	it('calls discardClipboardImage when removing an attached image in compose view', async () => {
		electronApi.selectImages = () => Promise.resolve(['C:\\temp\\palette-clip.png']);
		const discardSpy = spyOn(electronApi, 'discardClipboardImage');
		const view = await renderPalette();

		await act(async () => {
			view.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
		});
		await act(async () => {
			view.root.findByProps({ title: 'Attach images' }).props.onClick();
			await Promise.resolve();
		});
		await act(async () => {
			view.root.findByProps({ title: 'Remove' }).props.onClick();
		});
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\palette-clip.png');
	});

	it('discards attached clipboard images when clearCompose runs via Back, Escape, or onPaletteHide', async () => {
		electronApi.selectImages = () => Promise.resolve(['C:\\temp\\clear-1.png', 'C:\\temp\\clear-2.png']);
		const discardSpy = spyOn(electronApi, 'discardClipboardImage');
		const view = await renderPalette();

		const attachTwo = async () => {
			await act(async () => {
				view.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
			});
			await act(async () => {
				view.root.findByProps({ title: 'Attach images' }).props.onClick();
				await Promise.resolve();
			});
		};

		await attachTwo();
		await act(async () => {
			view.root.findByProps({ title: 'Back' }).props.onClick();
		});
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\clear-1.png');
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\clear-2.png');

		discardSpy.mockClear();
		await attachTwo();
		await act(async () => {
			view.root.findByProps({ className: 'frosted-field' }).props.onKeyDown({ key: 'Escape' });
		});
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\clear-1.png');
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\clear-2.png');

		discardSpy.mockClear();
		await attachTwo();
		await act(async () => {
			electronApi.simulatePaletteHide();
		});
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\clear-1.png');
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\clear-2.png');
	});

	it('prevents default caret jump on ArrowDown/ArrowUp and discards in-flight paste after clearCompose', async () => {
		let resolvePaste: ((path: string | null) => void) | undefined;
		electronApi.saveClipboardImage = () =>
			new Promise<string | null>((resolve) => {
				resolvePaste = resolve;
			});
		const discardSpy = spyOn(electronApi, 'discardClipboardImage');
		const view = await renderPalette();

		let downPrevented = false;
		await act(async () => {
			view.root.findByProps({ className: 'frosted-field' }).props.onKeyDown({
				key: 'ArrowDown',
				preventDefault: () => {
					downPrevented = true;
				},
			});
		});
		expect(downPrevented).toBe(true);

		let upPrevented = false;
		await act(async () => {
			view.root.findByProps({ className: 'frosted-field' }).props.onKeyDown({
				key: 'ArrowUp',
				preventDefault: () => {
					upPrevented = true;
				},
			});
		});
		expect(upPrevented).toBe(true);

		await act(async () => {
			view.root.findByProps({ className: 'recipient-row selected' }).props.onClick();
		});
		await act(async () => {
			void view.root.findByProps({ className: 'frosted-field' }).props.onPaste({
				clipboardData: { types: ['image/png'], getData: () => '' },
				currentTarget: { selectionStart: 0, selectionEnd: 0 },
				preventDefault: () => {},
			});
		});
		await act(async () => {
			view.root.findByProps({ title: 'Back' }).props.onClick();
		});
		await act(async () => {
			resolvePaste?.('C:\\temp\\late-paste.png');
			await Promise.resolve();
		});
		expect(discardSpy).toHaveBeenCalledWith('C:\\temp\\late-paste.png');
	});
});
