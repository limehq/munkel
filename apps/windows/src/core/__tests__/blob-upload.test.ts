import { afterEach, describe, it, expect } from 'bun:test';
import { MAX_BLOB_BYTES } from '@munkel/shared-wire/wire-constants';
import {
	blobBaseUrl,
	generateBlobKey,
	uploadBlob,
} from '../blob-upload';
import { FakeTimers } from '../../test-support/fake-timers';

describe('blobBaseUrl', () => {
	it('strips /ws path and swaps ws → http', () => {
		expect(blobBaseUrl('ws://relay.example/ws?group=g&member=m')).toBe(
			'http://relay.example/',
		);
	});
	it('swaps wss → https and preserves port', () => {
		expect(blobBaseUrl('wss://relay.example:8787/ws?group=g&member=m')).toBe(
			'https://relay.example:8787/',
		);
	});
	it('preserves the trailing path that is NOT /ws', () => {
		expect(blobBaseUrl('wss://host:8787/relay/')).toBe('https://host:8787/relay/');
	});
	it('handles a relay URL with no path at all', () => {
		expect(blobBaseUrl('ws://127.0.0.1:8787')).toBe('http://127.0.0.1:8787/');
	});
	it('throws on http(s) URLs', () => {
		expect(() => blobBaseUrl('http://relay.example')).toThrow(/ws/);
		expect(() => blobBaseUrl('https://relay.example')).toThrow(/ws/);
	});
	it('throws on URLs with credentials', () => {
		expect(() => blobBaseUrl('wss://user:pass@relay.example/ws')).toThrow(
			/credentials/,
		);
	});
});

describe('generateBlobKey', () => {
	it('produces a URL-safe key of expected length', () => {
		const k = generateBlobKey();
		expect(k).toMatch(/^[A-Za-z0-9_-]+$/);
		// 24 bytes → 32 base64url chars.
		expect(k.length).toBe(32);
	});
	it('produces distinct keys across calls', () => {
		const keys = new Set(Array.from({ length: 32 }, () => generateBlobKey()));
		expect(keys.size).toBe(32);
	});
});

const VALID_GROUP_ID = '0123456789abcdef0123456789abcdef';
const VALID_KEY = 'keyabcd123456789';

describe('uploadBlob', () => {
	function mockFetch(responder: (url: string, init: RequestInit) => Promise<Response> | Response): typeof fetch {
		return (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input.toString();
			return responder(url, init ?? {});
		}) as typeof fetch;
	}

	function mockResponse(status: number, body = ''): Response {
		return new Response(body, { status, statusText: status === 204 ? 'No Content' : 'Error' });
	}

	it('PUTs to <base>/blob/<group>/<key> with octet-stream body', async () => {
		let captured: { url: string; method: string; body: Uint8Array; contentType: string } | null = null;
		const fetchImpl = mockFetch(async (url, init) => {
			const body = init.body as Uint8Array;
			captured = {
				url,
				method: init.method ?? 'GET',
				body,
				contentType: (init.headers as Record<string, string> | undefined)?.['content-type'] ?? '',
			};
			return mockResponse(204);
		});

		const body = new Uint8Array([1, 2, 3, 4]);
		const result = await uploadBlob('ws://relay/ws?group=g&member=m', VALID_GROUP_ID, VALID_KEY, body, fetchImpl);
		expect(result.ok).toBe(true);
		expect(result.status).toBe(204);
		expect(captured).not.toBeNull();
		expect(captured!.url).toBe(`http://relay/blob/${VALID_GROUP_ID}/${VALID_KEY}`);
		expect(captured!.method).toBe('PUT');
		expect(Array.from(captured!.body)).toEqual([1, 2, 3, 4]);
		expect(captured!.contentType).toBe('application/octet-stream');
	});

	it('returns ok:false on 413 with the server message', async () => {
		const fetchImpl = mockFetch(async () => mockResponse(413, 'Payload too large'));
		const result = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, new Uint8Array([1]), fetchImpl);
		expect(result.ok).toBe(false);
		expect(result.status).toBe(413);
		expect(result.error).toMatch(/Payload too large/);
	});

	it('returns ok:false on non-2xx with the status text', async () => {
		const fetchImpl = mockFetch(async () => mockResponse(500, 'boom'));
		const result = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, new Uint8Array([1]), fetchImpl);
		expect(result.ok).toBe(false);
		expect(result.status).toBe(500);
		expect(result.error).toMatch(/500/);
	});

	it('returns ok:false on network error', async () => {
		const fetchImpl = mockFetch(async () => {
			throw new Error('ECONNREFUSED');
		});
		const result = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, new Uint8Array([1]), fetchImpl);
		expect(result.ok).toBe(false);
		expect(result.error).toMatch(/ECONNREFUSED/);
	});

	it('returns ok:false on empty body', async () => {
		const fetchImpl = mockFetch(async () => mockResponse(204));
		const result = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, new Uint8Array(0), fetchImpl);
		expect(result.ok).toBe(false);
		expect(result.error).toMatch(/Empty/);
	});

	it('returns ok:false when body exceeds MAX_BLOB_BYTES', async () => {
		const fetchImpl = mockFetch(async () => mockResponse(204));
		const big = new Uint8Array(MAX_BLOB_BYTES + 1);
		const result = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, big, fetchImpl);
		expect(result.ok).toBe(false);
		expect(result.error).toMatch(/too large/);
	});

	it('rejects groupId failing GROUP_ID_REGEX without calling fetch', async () => {
		let called = false;
		const fetchImpl = mockFetch(async () => {
			called = true;
			return mockResponse(204);
		});
		for (const badGroupId of ['../evil', 'gid', '0123456789abcdef0123456789abcde', '0123456789abcdef0123456789abcdeg']) {
			const result = await uploadBlob('ws://relay/ws', badGroupId, VALID_KEY, new Uint8Array([1]), fetchImpl);
			expect(result.ok).toBe(false);
			expect(result.error).toBe('Invalid groupId');
		}
		expect(called).toBe(false);
	});

	it('rejects r2Key failing BLOB_KEY_REGEX without calling fetch', async () => {
		let called = false;
		const fetchImpl = mockFetch(async () => {
			called = true;
			return mockResponse(204);
		});
		for (const badKey of ['../etc/passwd0000', 'validprefix1234?a=b', 'short', 'a'.repeat(129)]) {
			const result = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, badKey, new Uint8Array([1]), fetchImpl);
			expect(result.ok).toBe(false);
			expect(result.error).toBe('Invalid r2Key');
		}
		expect(called).toBe(false);
	});

	describe('uploadBlob timeout & abort', () => {
		let timers: FakeTimers | null = null;

		afterEach(() => {
			timers?.restore();
			timers = null;
		});

		it('times out via AbortController when fetch stalls past timeoutMs', async () => {
			timers = new FakeTimers();
			timers.install();
			let capturedSignal: AbortSignal | undefined;
			const fetchImpl = mockFetch((_url, init) => {
				capturedSignal = init.signal ?? undefined;
				return new Promise<Response>((_resolve, reject) => {
					init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
				});
			});

			const pending = uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, new Uint8Array([1]), fetchImpl, 500);
			expect(capturedSignal?.aborted).toBe(false);

			timers.advance(500);
			const result = await pending;
			expect(capturedSignal?.aborted).toBe(true);
			expect(result.ok).toBe(false);
			expect(result.error).toBe('Blob upload timed out');
		});

		it('aborts cleanly when external signal is already aborted or aborts mid-flight', async () => {
			const preAborted = new AbortController();
			preAborted.abort();
			let called = false;
			const noopFetch = mockFetch(async () => {
				called = true;
				return mockResponse(204);
			});
			const resPre = await uploadBlob(
				'ws://relay/ws',
				VALID_GROUP_ID,
				VALID_KEY,
				new Uint8Array([1]),
				noopFetch,
				500,
				preAborted.signal,
			);
			expect(resPre).toEqual({ ok: false, error: 'Blob upload aborted' });
			expect(called).toBe(false);

			const controller = new AbortController();
			const stalledFetch = mockFetch(
				() => new Promise<Response>(() => {}),
			);
			const pending = uploadBlob(
				'ws://relay/ws',
				VALID_GROUP_ID,
				VALID_KEY,
				new Uint8Array([1]),
				stalledFetch,
				5000,
				controller.signal,
			);
			controller.abort();
			expect(await pending).toEqual({ ok: false, error: 'Blob upload aborted' });
		});

		it('rejects non-positive timeoutMs', async () => {
			const res = await uploadBlob('ws://relay/ws', VALID_GROUP_ID, VALID_KEY, new Uint8Array([1]), fetch, 0);
			expect(res).toEqual({ ok: false, error: 'Invalid timeoutMs' });
		});
	});
});