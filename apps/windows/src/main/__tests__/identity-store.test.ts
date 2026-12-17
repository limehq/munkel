import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IdentityStore } from '../identity-store';

describe('IdentityStore save/load (permissions + round-trip)', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('saves state.json with restricted permissions on POSIX', () => {
		const store = new IdentityStore(dir);
		// Materialize a state file via load() (creates default).
		store.load();

		const filePath = path.join(dir, 'state.json');
		if (process.platform !== 'win32') {
			const info = fs.statSync(filePath);
			expect(info.mode & 0o777).toBe(0o600);
		}
	});

	it('round-trips persisted state via load() after patch mutations', () => {
		const store = new IdentityStore(dir);
		store.patch({ displayName: 'Round Trip', githubLogin: 'roundtrip' });
		store.addCircle('blue-table-42', 'wss://relay.example');

		const reloaded = new IdentityStore(dir).load();
		expect(reloaded.displayName).toBe('Round Trip');
		expect(reloaded.githubLogin).toBe('roundtrip');
		expect(reloaded.circles).toHaveLength(1);
		expect(reloaded.circles[0]?.code).toBe('blue-table-42');
		expect(reloaded.circles[0]?.relayUrl).toBe('wss://relay.example');
	});
});

describe('IdentityStore launchAtLogin (Plan 12 P2.1)', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('defaults launchAtLogin to false for a freshly created store', () => {
		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.launchAtLogin).toBe(false);
	});

	it('persists launchAtLogin=true via patch and reflects it on the next load', () => {
		const store = new IdentityStore(dir);
		store.patch({ launchAtLogin: true });

		const reloaded = store.load();
		expect(reloaded.launchAtLogin).toBe(true);
	});

	it('persists launchAtLogin=false via patch after previously being true', () => {
		const store = new IdentityStore(dir);
		store.patch({ launchAtLogin: true });
		store.patch({ launchAtLogin: false });

		expect(store.load().launchAtLogin).toBe(false);
	});

	it('does not disturb other identity fields when patching launchAtLogin', () => {
		const store = new IdentityStore(dir);
		store.patch({ displayName: 'Ada' });
		store.patch({ launchAtLogin: true });

		const state = store.load();
		expect(state.displayName).toBe('Ada');
		expect(state.launchAtLogin).toBe(true);
	});

	it('migrates a legacy state.json (no launchAtLogin field) to default false', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 1,
				memberId: 'legacy-member',
				displayName: 'Legacy',
				circles: [],
			}),
		);

		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.launchAtLogin).toBe(false);
		expect(state.memberId).toBe('legacy-member');
	});
});

describe('IdentityStore autoUpdateCheck (Plan 12 P3.7)', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('defaults autoUpdateCheck to true for a freshly created store', () => {
		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.autoUpdateCheck).toBe(true);
	});

	it('persists autoUpdateCheck=false via patch and reflects it on the next load', () => {
		const store = new IdentityStore(dir);
		store.patch({ autoUpdateCheck: false });

		const reloaded = store.load();
		expect(reloaded.autoUpdateCheck).toBe(false);
	});

	it('persists autoUpdateCheck=true via patch after previously being false', () => {
		const store = new IdentityStore(dir);
		store.patch({ autoUpdateCheck: false });
		store.patch({ autoUpdateCheck: true });

		expect(store.load().autoUpdateCheck).toBe(true);
	});

	it('does not disturb other identity fields when patching autoUpdateCheck', () => {
		const store = new IdentityStore(dir);
		store.patch({ displayName: 'Ada' });
		store.patch({ autoUpdateCheck: false });

		const state = store.load();
		expect(state.displayName).toBe('Ada');
		expect(state.autoUpdateCheck).toBe(false);
	});

	it('migrates a legacy state.json (no autoUpdateCheck field) to default true', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 1,
				memberId: 'legacy-member',
				displayName: 'Legacy',
				circles: [],
				launchAtLogin: true,
			}),
		);

		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.autoUpdateCheck).toBe(true);
		expect(state.launchAtLogin).toBe(true);
		expect(state.memberId).toBe('legacy-member');
	});
});

describe('IdentityStore paletteHotkey (Plan 12 P3.1)', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('defaults paletteHotkey to Ctrl+Shift+M for a freshly created store', () => {
		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.paletteHotkey).toBe('Ctrl+Shift+M');
	});

	it('persists a rebound paletteHotkey via patch and reflects it on the next load', () => {
		const store = new IdentityStore(dir);
		store.patch({ paletteHotkey: 'Ctrl+Alt+P' });

		const reloaded = store.load();
		expect(reloaded.paletteHotkey).toBe('Ctrl+Alt+P');
	});

	it('does not disturb other identity fields when patching paletteHotkey', () => {
		const store = new IdentityStore(dir);
		store.patch({ displayName: 'Ada' });
		store.patch({ paletteHotkey: 'Ctrl+Alt+P' });

		const state = store.load();
		expect(state.displayName).toBe('Ada');
		expect(state.paletteHotkey).toBe('Ctrl+Alt+P');
	});

	it('migrates a legacy state.json (no paletteHotkey field) to the default', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 1,
				memberId: 'legacy-member',
				displayName: 'Legacy',
				circles: [],
			}),
		);

		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.paletteHotkey).toBe('Ctrl+Shift+M');
		expect(state.memberId).toBe('legacy-member');
	});

	it('resets an invalid/corrupted paletteHotkey value on load to the default', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 1,
				memberId: 'legacy-member',
				displayName: 'Legacy',
				circles: [],
				paletteHotkey: 'not a real accelerator',
			}),
		);

		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.paletteHotkey).toBe('Ctrl+Shift+M');
	});
});

describe('IdentityStore allowInScreenshots (Plan 13 item 5)', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('defaults allowInScreenshots to false for a freshly created store', () => {
		const store = new IdentityStore(dir);
		expect(store.load().allowInScreenshots).toBe(false);
	});

	it('persists allowInScreenshots=true via patch and reflects it on the next load', () => {
		const store = new IdentityStore(dir);
		store.patch({ allowInScreenshots: true });

		expect(store.load().allowInScreenshots).toBe(true);
	});

	it('persists allowInScreenshots=false via patch after previously being true', () => {
		const store = new IdentityStore(dir);
		store.patch({ allowInScreenshots: true });
		store.patch({ allowInScreenshots: false });

		expect(store.load().allowInScreenshots).toBe(false);
	});

	it('migrates a legacy state.json (no allowInScreenshots field) to default false', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 1,
				memberId: 'legacy-member',
				displayName: 'Legacy',
				circles: [],
			}),
		);

		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.allowInScreenshots).toBe(false);
		expect(state.memberId).toBe('legacy-member');
	});
});

describe('IdentityStore showOwnNotchMessages & v4 fields', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('defaults showOwnNotchMessages to true, preferredDisplayId to null, and version to 4', () => {
		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.showOwnNotchMessages).toBe(true);
		expect(state.preferredDisplayId).toBeNull();
		expect(state.localSalt).toHaveLength(32);
		expect(state.version).toBe(4);
	});

	it('persists showOwnNotchMessages=false via patch and reflects it on the next load', () => {
		const store = new IdentityStore(dir);
		store.patch({ showOwnNotchMessages: false });

		expect(store.load().showOwnNotchMessages).toBe(false);
	});

	it('persists showOwnNotchMessages=true via patch after previously being false', () => {
		const store = new IdentityStore(dir);
		store.patch({ showOwnNotchMessages: false });
		store.patch({ showOwnNotchMessages: true });

		expect(store.load().showOwnNotchMessages).toBe(true);
	});

	it('persists preferredDisplayId via patch and resets invalid values to null', () => {
		const store = new IdentityStore(dir);
		store.patch({ preferredDisplayId: 42 });
		expect(store.load().preferredDisplayId).toBe(42);

		const filePath = path.join(dir, 'state.json');
		const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
		raw.preferredDisplayId = 'not-a-number';
		fs.writeFileSync(filePath, JSON.stringify(raw));
		expect(new IdentityStore(dir).load().preferredDisplayId).toBeNull();
	});

	it('migrates legacy state.json to v4, sets localSalt, and strips devEchoBroadcasts', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 1,
				memberId: 'legacy-member',
				displayName: 'Legacy',
				circles: [],
				devEchoBroadcasts: true,
			}),
		);

		const store = new IdentityStore(dir);
		const state = store.load();
		expect(state.showOwnNotchMessages).toBe(true);
		expect(state.version).toBe(4);
		expect(state.localSalt).toHaveLength(32);
		expect(state.memberId).toBe('legacy-member');
		const onDisk = JSON.parse(fs.readFileSync(filePath, 'utf8'));
		expect(onDisk.version).toBe(4);
		expect(onDisk.devEchoBroadcasts).toBeUndefined();
	});
});

describe('IdentityStore recovery & temp sweep', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('backs up unreadable state.json to state.json.corrupt before resetting to default', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(filePath, '{corrupt json!!!');

		const state = new IdentityStore(dir).load();
		expect(state.version).toBe(4);
		expect(state.circles).toEqual([]);
		expect(fs.readFileSync(`${filePath}.corrupt`, 'utf8')).toBe('{corrupt json!!!');
		expect(JSON.parse(fs.readFileSync(filePath, 'utf8')).version).toBe(4);
	});

	it('preserves existing state.json.corrupt and writes a timestamped backup on subsequent corruptions', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(filePath, '{corrupt-1');
		new IdentityStore(dir).load();
		expect(fs.readFileSync(`${filePath}.corrupt`, 'utf8')).toBe('{corrupt-1');

		fs.writeFileSync(filePath, '{corrupt-2');
		new IdentityStore(dir).load();

		expect(fs.readFileSync(`${filePath}.corrupt`, 'utf8')).toBe('{corrupt-1');
		const extraBackups = fs
			.readdirSync(dir)
			.filter((name) => name.startsWith('state.json.corrupt-'));
		expect(extraBackups).toHaveLength(1);
		expect(fs.readFileSync(path.join(dir, extraBackups[0]!), 'utf8')).toBe('{corrupt-2');
	});

	it('keeps memberId and circles in memory when migration save throws EPERM without creating .corrupt', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 3,
				memberId: 'keep-member-v3',
				displayName: 'V3 User',
				circles: [{ code: 'blue-table-42', relayUrl: 'wss://relay.example', joinedAt: '2026-01-01T00:00:00.000Z' }],
			}),
		);

		const originalRename = fs.renameSync;
		let failOnce = true;
		const renameSpy = spyOn(fs, 'renameSync').mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
			if (failOnce) {
				failOnce = false;
				throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
			}
			return originalRename(from, to);
		}) as typeof fs.renameSync);
		const errorSpy = spyOn(console, 'error').mockImplementation(() => {});

		try {
			const state = new IdentityStore(dir).load();
			expect(state.memberId).toBe('keep-member-v3');
			expect(state.circles).toHaveLength(1);
			expect(state.circles[0]?.code).toBe('blue-table-42');
			expect(fs.existsSync(`${filePath}.corrupt`)).toBe(false);
		} finally {
			renameSpy.mockRestore();
			errorSpy.mockRestore();
		}
	});

	it('propagates transient readFileSync I/O errors instead of wiping state.json to .corrupt', () => {
		const filePath = path.join(dir, 'state.json');
		const originalContent = JSON.stringify({
			version: 4,
			memberId: 'keep-on-eperm',
			displayName: 'Safe',
			circles: [],
			localSalt: '00112233445566778899aabbccddeeff',
		});
		fs.writeFileSync(filePath, originalContent);

		const readSpy = spyOn(fs, 'readFileSync').mockImplementation(() => {
			throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
		});
		try {
			expect(() => new IdentityStore(dir).load()).toThrow(/EPERM/);
		} finally {
			readSpy.mockRestore();
		}

		expect(fs.existsSync(`${filePath}.corrupt`)).toBe(false);
		expect(fs.readFileSync(filePath, 'utf8')).toBe(originalContent);
	});

	it('treats non-object JSON roots (arrays, primitives) as corrupt and recovers cleanly', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(filePath, '[]');

		const state = new IdentityStore(dir).load();
		expect(state.version).toBe(4);
		expect(state.circles).toEqual([]);
		expect(fs.readFileSync(`${filePath}.corrupt`, 'utf8')).toBe('[]');
	});

	it('does not mask original save error when temp cleanup fails', () => {
		const store = new IdentityStore(dir);
		store.load();
		const renameSpy = spyOn(fs, 'renameSync').mockImplementation(() => {
			throw new Error('ENOSPC: no space left');
		});
		const rmSpy = spyOn(fs, 'rmSync').mockImplementation(() => {
			throw new Error('cleanup EBUSY');
		});
		try {
			expect(() => store.patch({ displayName: 'Fail' })).toThrow('ENOSPC: no space left');
		} finally {
			renameSpy.mockRestore();
			rmSpy.mockRestore();
		}
	});

	it('sweeps stale state.json.*.tmp files on load without disturbing state.json', () => {
		const store = new IdentityStore(dir);
		const initial = store.load();
		const staleTmp = path.join(dir, 'state.json.99999.tmp');
		const unrelated = path.join(dir, 'other.tmp');
		fs.writeFileSync(staleTmp, 'partial');
		fs.writeFileSync(unrelated, 'keep');

		const reloaded = new IdentityStore(dir).load();
		expect(reloaded.memberId).toBe(initial.memberId);
		expect(fs.existsSync(staleTmp)).toBe(false);
		expect(fs.existsSync(unrelated)).toBe(true);
	});
});

describe('IdentityStore last palette target (issue #125)', () => {
	let dir: string;

	beforeEach(() => {
		dir = fs.mkdtempSync(path.join(os.tmpdir(), 'munkel-identity-store-'));
	});

	afterEach(() => {
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('defaults lastPaletteChannel and lastPaletteMember to null for a fresh store', () => {
		const state = new IdentityStore(dir).load();
		expect(state.lastPaletteChannel).toBeNull();
		expect(state.lastPaletteMember).toBeNull();
	});

	it('persists the last palette target across a reload', () => {
		new IdentityStore(dir).patch({ lastPaletteChannel: 'blue-table-42', lastPaletteMember: 'bob-uuid' });

		const reloaded = new IdentityStore(dir).load();
		expect(reloaded.lastPaletteChannel).toBe('blue-table-42');
		expect(reloaded.lastPaletteMember).toBe('bob-uuid');
	});

	it('persists a null member (Everyone row) after a member was remembered', () => {
		const store = new IdentityStore(dir);
		store.patch({ lastPaletteChannel: 'blue-table-42', lastPaletteMember: 'bob-uuid' });
		store.patch({ lastPaletteChannel: 'blue-table-42', lastPaletteMember: null });

		expect(store.load().lastPaletteMember).toBeNull();
	});

	it('setLastPaletteTarget persists a valid channel and member', () => {
		const store = new IdentityStore(dir);
		store.setLastPaletteTarget({ channel: 'blue-table-42', member: 'bob-uuid' });

		expect(new IdentityStore(dir).load().lastPaletteChannel).toBe('blue-table-42');
		expect(new IdentityStore(dir).load().lastPaletteMember).toBe('bob-uuid');
	});

	it('setLastPaletteTarget sanitizes a malformed payload to null', () => {
		const store = new IdentityStore(dir);
		store.setLastPaletteTarget({ channel: 7, member: '' } as unknown as { channel: string; member: string });
		store.setLastPaletteTarget(null as unknown as { channel: string; member: string });

		expect(store.load().lastPaletteChannel).toBeNull();
		expect(store.load().lastPaletteMember).toBeNull();
	});

	it('sanitizes a hand-edited non-string or empty palette target back to null', () => {
		const filePath = path.join(dir, 'state.json');
		fs.writeFileSync(
			filePath,
			JSON.stringify({
				version: 2,
				memberId: 'self-member',
				displayName: 'Self',
				circles: [],
				lastPaletteChannel: 42,
				lastPaletteMember: '',
			}),
		);

		const state = new IdentityStore(dir).load();
		expect(state.lastPaletteChannel).toBeNull();
		expect(state.lastPaletteMember).toBeNull();
	});
});
