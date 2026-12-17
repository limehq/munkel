import { GROUP_ID_REGEX } from '@munkel/shared-wire/protocol';
import { BLOB_KEY_REGEX, MAX_BLOB_BYTES } from '@munkel/shared-wire/wire-constants';

export function blobBaseUrl(relayUrl: string): string {
	const u = new URL(relayUrl);
	if (u.protocol !== 'ws:' && u.protocol !== 'wss:') {
		throw new Error(`relayUrl must use ws:// or wss:// (got ${u.protocol})`);
	}
	if (u.username || u.password) {
		throw new Error('relayUrl must not include credentials');
	}
	u.protocol = u.protocol === 'ws:' ? 'http:' : 'https:';
	u.search = '';
	u.hash = '';
	if (u.pathname === '/ws' || u.pathname === '/ws/') {
		u.pathname = '/';
	}
	if (!u.pathname.endsWith('/')) u.pathname += '/';
	return u.toString();
}

export function generateBlobKey(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(24));
	return Buffer.from(bytes).toString('base64url');
}

export interface UploadResult {
	ok: boolean;
	status?: number;
	error?: string;
}

export const UPLOAD_TIMEOUT_MS = 30_000;

export async function uploadBlob(
	relayUrl: string,
	groupId: string,
	r2Key: string,
	body: Uint8Array,
	fetchImpl: typeof fetch = fetch,
	timeoutMs: number = UPLOAD_TIMEOUT_MS,
	signal?: AbortSignal,
): Promise<UploadResult> {
	if (!groupId || !r2Key) {
		return { ok: false, error: 'Missing groupId or r2Key' };
	}
	if (!GROUP_ID_REGEX.test(groupId)) {
		return { ok: false, error: 'Invalid groupId' };
	}
	if (!BLOB_KEY_REGEX.test(r2Key)) {
		return { ok: false, error: 'Invalid r2Key' };
	}
	if (body.byteLength === 0) {
		return { ok: false, error: 'Empty body' };
	}
	if (body.byteLength > MAX_BLOB_BYTES) {
		return {
			ok: false,
			error: `Body too large (${body.byteLength} bytes; max ${MAX_BLOB_BYTES})`,
		};
	}
	if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
		return { ok: false, error: 'Invalid timeoutMs' };
	}
	if (signal?.aborted) {
		return { ok: false, error: 'Blob upload aborted' };
	}
	const url = `${blobBaseUrl(relayUrl)}blob/${groupId}/${r2Key}`;
	const controller = new AbortController();
	let timedOut = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let settleAbort!: (err: Error) => void;
	const abortRace = new Promise<never>((_, reject) => {
		settleAbort = reject;
	});
	const onAbort = () => {
		controller.abort();
		settleAbort(new Error('Blob upload aborted'));
	};
	signal?.addEventListener('abort', onAbort, { once: true });

	async function run(): Promise<UploadResult> {
		let res: Response;
		try {
			res = await fetchImpl(url, {
				method: 'PUT',
				body: body as BodyInit,
				headers: { 'content-type': 'application/octet-stream' },
				signal: controller.signal,
			});
		} catch (err) {
			if (timedOut) {
				return { ok: false, error: 'Blob upload timed out' };
			}
			if (controller.signal.aborted) {
				return { ok: false, error: 'Blob upload aborted' };
			}
			return {
				ok: false,
				error: `Blob upload failed: ${err instanceof Error ? err.message : String(err)}`,
			};
		}
		if (res.status === 204) {
			return { ok: true, status: res.status };
		}
		const text = await res.text().catch(() => '');
		return {
			ok: false,
			status: res.status,
			error: `Blob upload failed (${res.status}): ${text || res.statusText}`,
		};
	}

	try {
		timer = setTimeout(() => {
			timedOut = true;
			controller.abort();
			settleAbort(new Error('Blob upload timed out'));
		}, timeoutMs);
		return await Promise.race([run(), abortRace]);
	} catch {
		return { ok: false, error: timedOut ? 'Blob upload timed out' : 'Blob upload aborted' };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', onAbort);
	}
}