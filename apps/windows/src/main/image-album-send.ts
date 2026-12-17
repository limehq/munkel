import { stat, readFile } from 'node:fs/promises';
import {
	imageCodec,
	isSourceSafe,
	MAX_SOURCE_BYTES,
	perThumbBudget,
	sealRaw,
	uploadBlob,
	generateBlobKey,
} from '../core';
import type { ImageItem } from '../core';
import { fileTooLargeReason, type SkippedImage } from '../shared/send-result';

const WINDOWS_DRIVE_ABS_RE = /^[A-Za-z]:[\\/]/;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

/**
 * Rejects non-strings, empty strings, control characters, UNC paths (`\\server\share`,
 * `//server/share`), Windows device paths (`\\.\...`, `\\?\...`), and relative paths so
 * Windows never initiates outbound SMB/NTLM connections or resolves unexpected paths.
 */
export function isSafeLocalImagePath(filePath: unknown): filePath is string {
	if (typeof filePath !== 'string' || filePath.length === 0) return false;
	if (CONTROL_CHAR_RE.test(filePath)) return false;
	if (filePath.replace(/\\/g, '/').startsWith('//')) return false;
	if (WINDOWS_DRIVE_ABS_RE.test(filePath)) return true;
	return filePath.startsWith('/');
}

export const READ_CONCURRENCY = 2;

export type ImageAlbumSendDeps = {
	stat: typeof stat;
	readFile: typeof readFile;
};

type PreparedSlot =
	| { index: number; item: ImageItem; fullData: Uint8Array }
	| { index: number; skip: SkippedImage };

export class ReadLimiter {
	private active = 0;
	private readonly queue: Array<() => void> = [];

	constructor(private readonly limit: number) {}

	async acquire(): Promise<void> {
		if (this.active < this.limit) {
			this.active++;
			return;
		}
		await new Promise<void>((resolve) => {
			this.queue.push(resolve);
		});
	}

	release(): void {
		const next = this.queue.shift();
		if (next) {
			next();
			return;
		}
		this.active--;
	}
}

async function prepareOneImage(
	path: string,
	index: number,
	perThumb: number,
	messageKey: CryptoKey,
	relayUrl: string,
	groupId: string,
	deps: ImageAlbumSendDeps,
	pipelineLimiter: ReadLimiter,
): Promise<PreparedSlot> {
	await pipelineLimiter.acquire();
	try {
		if (!isSafeLocalImagePath(path)) {
			return { index, skip: { path, reason: `Invalid image path: ${path}` } };
		}
		let fileStat;
		try {
			fileStat = await deps.stat(path);
		} catch (err) {
			const code = (err as { code?: string }).code;
			if (code === 'ENOENT') {
				return { index, skip: { path, reason: `File not found: ${path}` } };
			}
			return {
				index,
				skip: {
					path,
					reason: `Could not access ${path}: ${err instanceof Error ? err.message : String(err)}`,
				},
			};
		}

		if (!fileStat.isFile()) {
			return { index, skip: { path, reason: `Not a file: ${path}` } };
		}

		if (fileStat.size > MAX_SOURCE_BYTES) {
			return {
				index,
				skip: { path, reason: fileTooLargeReason(path, fileStat.size, MAX_SOURCE_BYTES) },
			};
		}

		let source: Uint8Array;
		try {
			source = new Uint8Array(await deps.readFile(path));
		} catch (err) {
			return {
				index,
				skip: {
					path,
					reason: `Could not read ${path}: ${err instanceof Error ? err.message : String(err)}`,
				},
			};
		}

		if (source.byteLength > MAX_SOURCE_BYTES) {
			return {
				index,
				skip: { path, reason: fileTooLargeReason(path, source.byteLength, MAX_SOURCE_BYTES) },
			};
		}

		if (!isSourceSafe(source)) {
			return { index, skip: { path, reason: `Could not encode ${path}` } };
		}

		const full = await imageCodec.prepareFull(source);
		if (!full) {
			return { index, skip: { path, reason: `Could not encode ${path}` } };
		}

		const sealedFull = await sealRaw(full.data, messageKey);
		const r2Key = generateBlobKey();
		const upload = await uploadBlob(relayUrl, groupId, r2Key, sealedFull);
		if (!upload.ok) {
			return { index, skip: { path, reason: upload.error ?? 'Blob upload failed' } };
		}

		const thumb = await imageCodec.makeThumbnail(source, perThumb);
		if (!thumb) {
			return { index, skip: { path, reason: `Could not thumbnail ${path}` } };
		}

		return {
			index,
			item: {
				r2Key,
				mime: 'image/avif',
				width: full.width,
				height: full.height,
				byteLen: sealedFull.byteLength,
				thumb: Buffer.from(thumb.data).toString('base64'),
			},
			fullData: full.data,
		};
	} finally {
		pipelineLimiter.release();
	}
}

export async function prepareImageAlbum(
	imagePaths: string[],
	messageKey: CryptoKey,
	relayUrl: string,
	groupId: string,
	deps: ImageAlbumSendDeps = { stat, readFile },
): Promise<{ items: ImageItem[]; skipped: SkippedImage[]; fullImages: Map<string, Uint8Array> }> {
	const perThumb = perThumbBudget(imagePaths.length);
	const readLimiter = new ReadLimiter(READ_CONCURRENCY);

	const slots = await Promise.all(
		imagePaths.map((path, index) =>
			prepareOneImage(path, index, perThumb, messageKey, relayUrl, groupId, deps, readLimiter),
		),
	);

	const skipped: SkippedImage[] = [];
	const items: ImageItem[] = [];
	const fullImages = new Map<string, Uint8Array>();
	for (const slot of slots.sort((a, b) => a.index - b.index)) {
		if ('skip' in slot) {
			skipped.push(slot.skip);
		} else {
			items.push(slot.item);
			fullImages.set(slot.item.r2Key, slot.fullData);
		}
	}

	return { items, skipped, fullImages };
}
