import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { mkdtemp, truncate, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildControlHandler, type ControlAppState } from '../control-handlers';
import type { CircleState } from '../../shared/types';
import type { ControlRequest, ControlResponse } from '@munkel/shared-wire/control';
import type { SendResult } from '../group-session';

function fakeState(opts: {
	circles?: CircleState[];
	sendChat?: ControlAppState['sendChat'];
	sendImages?: ControlAppState['sendImages'];
}): ControlAppState {
	return {
		getState: () => ({ circles: opts.circles ?? [] }),
		sendChat:
			opts.sendChat ?? (async () => ({ ok: true })),
		sendImages:
			opts.sendImages ?? (async () => ({ ok: true })),
	};
}

function circle(
	code: string,
	members: Array<{ memberId: string; displayName?: string; status?: import('../../shared/types').PresenceStatus }> = [],
	isConnected = true,
): CircleState {
	return {
		code,
		groupId: `g-${code}`,
		isConnected,
		members: members.map((m) => ({ ...m, joinedAt: '2026-01-01T00:00:00.000Z' })),
		relayUrl: 'wss://relay.example',
	};
}

async function call(
	state: ControlAppState,
	request: ControlRequest,
): Promise<ControlResponse> {
	return buildControlHandler(state)(request);
}

describe('control-handlers', () => {
	describe('groups', () => {
		it('returns an empty list when no circles are joined', async () => {
			const response = await call(fakeState({}), { action: 'groups' });
			expect(response).toEqual({ ok: true, groups: [] });
		});

		it('snapshots each circle with code, connected flag, and member labels', async () => {
			const state = fakeState({
				circles: [
					circle(
						'blue-table-42',
						[
							{ memberId: 'a1', displayName: 'Alex' },
							{ memberId: 'b2' }, // no display name → falls back to memberId
						],
						true,
					),
					circle('kaffee', [{ memberId: 'c3', displayName: 'Chris' }], false),
				],
			});
			const response = await call(state, { action: 'groups' });
			expect(response.ok).toBe(true);
			expect(response.groups).toEqual([
				{ code: 'blue-table-42', connected: true, members: ['Alex', 'b2'] },
				{ code: 'kaffee', connected: false, members: ['Chris'] },
			]);
		});

		it('ignores optional member status when labeling members', async () => {
			const state = fakeState({
				circles: [
					circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex', status: 'dnd' }]),
				],
			});
			const response = await call(state, { action: 'groups' });
			expect(response.ok).toBe(true);
			expect(response.groups).toEqual([
				{ code: 'blue-table-42', connected: true, members: ['Alex'] },
			]);
		});
	});

	describe('send — circle-scoped', () => {
		it('resolves an exact circle code and forwards the text + recipient', async () => {
			let captured: { code: string; text: string; to?: string } | null = null;
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }])],
				sendChat: async (code, text, to) => {
					captured = { code, text, to };
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				to: 'Alex',
				text: 'deploy is green',
			});
			expect(response).toEqual({ ok: true });
			expect(captured).toEqual({
				code: 'blue-table-42',
				text: 'deploy is green',
				to: 'a1',
			});
		});

		it('accepts a unique circle-code prefix', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendChat: async (code) => {
					expect(code).toBe('blue-table-42');
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table',
				text: 'hi',
			});
			expect(response).toEqual({ ok: true });
		});

		it('rejects an unknown circle', async () => {
			const state = fakeState({ circles: [circle('blue-table-42')] });
			const response = await call(state, {
				action: 'send',
				group: 'kaffee',
				text: 'hi',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toContain('Unknown or ambiguous channel "kaffee"');
		});

		it('rejects an ambiguous circle prefix', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42'), circle('blue-table-99')],
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue',
				text: 'hi',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toContain('Unknown or ambiguous channel "blue"');
		});

		it('maps a missing recipient to a broadcast (no `to` on the wire)', async () => {
			let captured: { to?: string } | null = null;
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }])],
				sendChat: async (_code, _text, to) => {
					captured = { to };
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				to: 'all',
				text: 'coffee?',
			});
			expect(response).toEqual({ ok: true });
			expect(captured?.to).toBeUndefined();
		});

		it('rejects a recipient that is not online in the circle', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }])],
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				to: 'Sam',
				text: 'hi',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe('"Sam" isn\'t online in blue-table-42');
		});

		it('rejects an ambiguous recipient inside the circle', async () => {
			const state = fakeState({
				circles: [
					circle('blue-table-42', [
						{ memberId: 'a1', displayName: 'Alex' },
						{ memberId: 'a2', displayName: 'Alex' },
					]),
				],
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				to: 'Alex',
				text: 'hi',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe('"Alex" is ambiguous in blue-table-42');
		});

		it('surfaces sendChat failures as an error envelope', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendChat: async () => ({ ok: false }),
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'hi',
			});
			expect(response).toEqual({
				ok: false,
				error: 'Send failed — no connection to the relay?',
			});
		});

		it('passes through the sendChat error message verbatim when provided', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendChat: async () => ({ ok: false, error: 'Message too long (49500 chars; max 49152).' }),
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: '...'.repeat(15_000),
			});
			expect(response).toEqual({
				ok: false,
				error: 'Message too long (49500 chars; max 49152).',
			});
		});
	});

	describe('send — recipient-only (dm)', () => {
		it('resolves a unique recipient across all circles', async () => {
			let captured: { code: string; to?: string } | null = null;
			const state = fakeState({
				circles: [
					circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }]),
					circle('kaffee', [{ memberId: 'c3', displayName: 'Chris' }]),
				],
				sendChat: async (code, _text, to) => {
					captured = { code, to };
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				to: 'Alex',
				text: 'hey',
			});
			expect(response).toEqual({ ok: true });
			expect(captured).toEqual({ code: 'blue-table-42', to: 'a1' });
		});

		it('reports an ambiguous recipient with the candidate circles', async () => {
			const state = fakeState({
				circles: [
					circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }]),
					circle('kaffee', [{ memberId: 'a2', displayName: 'Alex' }]),
				],
			});
			const response = await call(state, {
				action: 'send',
				to: 'Alex',
				text: 'hey',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toContain('"Alex" is in blue-table-42, kaffee');
			expect(response.groups).toEqual([
				{ code: 'blue-table-42', connected: true, members: ['Alex'] },
				{ code: 'kaffee', connected: true, members: ['Alex'] },
			]);
		});

		it('reports a recipient with no online matches', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }])],
			});
			const response = await call(state, {
				action: 'send',
				to: 'Sam',
				text: 'hey',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toContain('No online member matches "Sam"');
		});

		it('rejects a dm-style broadcast', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alex' }])],
			});
			const response = await call(state, {
				action: 'send',
				to: 'all',
				text: 'hi',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toContain('Broadcast needs a channel');
		});
	});

	describe('send — image', () => {
		let tempDir: string;

		beforeEach(async () => {
			tempDir = await mkdtemp(join(tmpdir(), 'munkel-control-handlers-'));
		});

		afterEach(async () => {
			await rm(tempDir, { recursive: true, force: true });
		});

		async function makeFile(name: string, bytes = 0): Promise<string> {
			const filePath = join(tempDir, name);
			await writeFile(filePath, '');
			if (bytes > 0) {
				await truncate(filePath, bytes);
			}
			return filePath;
		}

		it('routes imagePaths to sendImages with the caption as text', async () => {
			let captured: { group: string; paths: string[]; caption: string; to?: string } | null = null;
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
				sendImages: async (group, paths, caption, to) => {
					captured = { group, paths, caption, to };
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'look at this',
				imagePaths: [await makeFile('a.png'), await makeFile('b.png')],
				to: 'Alice',
			});
			expect(response).toEqual({ ok: true });
			expect(captured).toBeTruthy();
			expect(captured!.group).toBe('blue-table-42');
			expect(captured!.paths).toHaveLength(2);
			expect(captured!.caption).toBe('look at this');
			expect(captured!.to).toBe('a1');
		});

		it('rejects an image send without a circle code or recipient', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
			});
			const response = await call(state, {
				action: 'send',
				text: 'caption',
				imagePaths: [await makeFile('a.png')],
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe(
				'Image broadcast needs a channel — say `munkel <channel> <recipient> …` or use the app',
			);
		});

		it('resolves a unique recipient across circles when image has no group', async () => {
			let captured: { group: string; paths: string[]; caption: string; to?: string } | null = null;
			const state = fakeState({
				circles: [
					circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }]),
					circle('kaffee', [{ memberId: 'b2', displayName: 'Bob' }]),
				],
				sendImages: async (group, paths, caption, to) => {
					captured = { group, paths, caption, to };
					return { ok: true };
				},
			});
			const file = await makeFile('a.png');
			const response = await call(state, {
				action: 'send',
				to: 'Alice',
				text: 'shot',
				imagePaths: [file],
			});
			expect(response).toEqual({ ok: true });
			expect(captured).toEqual({
				group: 'blue-table-42',
				paths: [file],
				caption: 'shot',
				to: 'a1',
			});
		});

		it('accepts a unique circle-code prefix for image sends', async () => {
			let captured: { group: string; paths: string[]; caption: string; to?: string } | null = null;
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
				sendImages: async (group, paths, caption, to) => {
					captured = { group, paths, caption, to };
					return { ok: true };
				},
			});
			const file = await makeFile('a.png');
			const response = await call(state, {
				action: 'send',
				group: 'blue-table',
				to: 'Alice',
				imagePaths: [file],
			});
			expect(response).toEqual({ ok: true });
			expect(captured).toEqual({
				group: 'blue-table-42',
				paths: [file],
				caption: '',
				to: 'a1',
			});
		});

		it('maps "all" to broadcast (to === undefined) on circle-scoped image sends', async () => {
			let captured: { group: string; to?: string } | null = null;
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
				sendImages: async (group, _paths, _caption, to) => {
					captured = { group, to };
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				to: 'all',
				imagePaths: [await makeFile('a.png')],
			});
			expect(response).toEqual({ ok: true });
			expect(captured).toEqual({ group: 'blue-table-42', to: undefined });
		});

		it('rejects "all" broadcast on image send without a circle', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
			});
			const response = await call(state, {
				action: 'send',
				to: 'all',
				imagePaths: [await makeFile('a.png')],
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe(
				'Image broadcast needs a channel — say `munkel <channel> <recipient> …` or use the app',
			);
		});

		it('passes source: "cli" to sendImages', async () => {
			let capturedSource: string | undefined;
			const state = fakeState({
				circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
				sendImages: async (_group, _paths, _caption, _to, source) => {
					capturedSource = source;
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'shot',
				imagePaths: [await makeFile('a.png')],
			});
			expect(response).toEqual({ ok: true });
			expect(capturedSource).toBe('cli');
		});

		it('defers missing image files to sendImages', async () => {
			const missingPath = join(tempDir, 'does-not-exist.png');
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendImages: async (_group, paths) => {
					expect(paths).toEqual([missingPath]);
					return {
						ok: false,
						error: 'Could not send any images',
						skipped: [{ path: missingPath, reason: `File not found: ${missingPath}` }],
					};
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'caption',
				imagePaths: [missingPath],
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe('Could not send any images');
			expect(response.skipped?.[0]?.path).toBe(missingPath);
		});

		it('rejects unsupported image formats', async () => {
			const txtPath = await makeFile('notes.txt');
			const state = fakeState({});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'caption',
				imagePaths: [txtPath],
			});
			expect(response.ok).toBe(false);
			expect(response.error).toMatch(/Unsupported image format/);
			expect(response.error).toContain('notes.txt');
		});

		it('defers oversized image files to sendImages using MAX_SOURCE_BYTES', async () => {
			const bigPath = await makeFile('huge.png', 51 * 1024 * 1024);
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendImages: async (_group, paths) => {
					expect(paths).toEqual([bigPath]);
					return {
						ok: false,
						error: 'Could not send any images',
						skipped: [
							{
								path: bigPath,
								reason: `File too large: ${bigPath} (51.0 MiB; max 32.0 MiB)`,
							},
						],
					};
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'caption',
				imagePaths: [bigPath],
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe('Could not send any images');
			expect(response.skipped?.[0]?.path).toContain('huge.png');
			expect(response.warning).toMatch(/Skipped 1 image/);
		});

		it('surfaces partial album success with named skip reasons', async () => {
			const goodPath = await makeFile('good.png');
			const badPath = await makeFile('bad.png');
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendImages: async () => ({
					ok: true,
					skipped: [{ path: badPath, reason: `Could not encode ${badPath}` }],
				}),
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'caption',
				imagePaths: [goodPath, badPath],
			});
			expect(response).toEqual({
				ok: true,
				warning: `Skipped 1 image:\n${badPath}: Could not encode ${badPath}`,
				skipped: [{ path: badPath, reason: `Could not encode ${badPath}` }],
			});
		});

		it('rejects more than 8 images', async () => {
			const paths = await Promise.all(
				Array.from({ length: 9 }, (_, i) => makeFile(`img${i}.png`)),
			);
			const state = fakeState({});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'caption',
				imagePaths: paths,
			});
			expect(response.ok).toBe(false);
			expect(response.error).toMatch(/Too many images/);
		});

		it('passes through sendImages errors verbatim', async () => {
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendImages: async () => ({
					ok: false,
					error: 'Could not encode C:/tmp/a.png',
				}),
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'caption',
				imagePaths: [await makeFile('a.png')],
			});
			expect(response).toEqual({
				ok: false,
				error: 'Could not encode C:/tmp/a.png',
			});
		});
	});

	describe('send — generic', () => {
		it('rejects an empty message', async () => {
			const response = await call(fakeState({}), {
				action: 'send',
				group: 'blue-table-42',
				text: '',
			});
			expect(response.ok).toBe(false);
			expect(response.error).toBe('Empty message');
		});

		it('passes source: "cli" to sendChat', async () => {
			let capturedSource: string | undefined;
			const state = fakeState({
				circles: [circle('blue-table-42')],
				sendChat: async (_code, _text, _to, source) => {
					capturedSource = source;
					return { ok: true };
				},
			});
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				text: 'hello',
			});
			expect(response).toEqual({ ok: true });
			expect(capturedSource).toBe('cli');
		});
	});

	it('rejects unknown actions', async () => {
		const response = await call(fakeState({}), { action: 'whatever' });
		expect(response).toEqual({ ok: false, error: 'Unknown action "whatever"' });
	});

	it('rejects UNC, device, and relative imagePaths before calling sendImages', async () => {
		let sendImagesCalled = false;
		const state = fakeState({
			circles: [circle('blue-table-42', [{ memberId: 'a1', displayName: 'Alice' }])],
			sendImages: async () => {
				sendImagesCalled = true;
				return { ok: true };
			},
		});

		for (const badPath of [
			'\\\\evil.example\\share\\pic.png',
			'//evil.example/share/pic.png',
			'\\\\.\\pipe\\pic.png',
			'\\\\?\\C:\\pic.png',
			'relative.png',
		]) {
			const response = await call(state, {
				action: 'send',
				group: 'blue-table-42',
				to: 'Alice',
				imagePaths: [badPath],
			});
			expect(response.ok).toBe(false);
			expect(response.error).toContain('Invalid image path');
		}
		expect(sendImagesCalled).toBe(false);
	});

	it('rejects malformed non-string ControlRequest fields at runtime', async () => {
		const state = fakeState({ circles: [circle('blue-table-42')] });
		expect((await call(state, { action: 'send', group: 123 as never, text: 'hi' })).ok).toBe(false);
		expect((await call(state, { action: 'send', group: 'blue-table-42', to: 123 as never, text: 'hi' })).ok).toBe(false);
		expect((await call(state, { action: 'send', group: 'blue-table-42', text: 123 as never })).ok).toBe(false);
		expect(
			(await call(state, { action: 'send', group: 'blue-table-42', imagePaths: [123] as never })).ok,
		).toBe(false);
	});
});
