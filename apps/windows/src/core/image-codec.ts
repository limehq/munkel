import imageSize from 'image-size';
import { MAX_IMAGES_PER_MESSAGE } from '@munkel/shared-wire/wire-constants';

export { MAX_IMAGES_PER_MESSAGE };

export const MAX_FULL_BYTES = 2 * 1024 * 1024;
export const MAX_FULL_PIXELS = 2048;
export const MAX_THUMB_BYTES = 12 * 1024;
export const MAX_THUMB_PIXELS = 256;
export const ALBUM_THUMB_BUDGET = 16_384;
export const MAX_SOURCE_BYTES = 32 * 1024 * 1024;
export const MAX_DECODE_PIXELS = 64 * 1024 * 1024;

const FULL_QUALITY_STEPS = [70, 50, 35];
const THUMB_QUALITY_STEPS = [60, 45, 30];

const FULL_PIXELS_STEPS = (max: number) =>
	[max, (max * 3) >> 2, max >> 1].filter((n) => n > 0);
const THUMB_PIXELS_STEPS = (max: number) =>
	[max, (max * 3) >> 2, max >> 1, max >> 2].filter((n) => n > 0);

type SharpModule = typeof import('sharp');
type SharpFn = SharpModule['default'];

let sharpModule: SharpFn | null = null;

async function getSharp(): Promise<SharpFn> {
	if (!sharpModule) {
		const mod = await import('sharp');
		sharpModule = mod.default;
	}
	return sharpModule;
}

export function perThumbBudget(imageCount: number): number {
	return Math.max(1_200, Math.floor(ALBUM_THUMB_BUDGET / Math.max(1, imageCount)));
}

export interface PreparedImage {
	data: Uint8Array;
	mime: 'image/avif';
	width: number;
	height: number;
}

export interface PreparedThumb {
	data: Uint8Array;
	width: number;
	height: number;
}

export interface ProbeResult {
	width: number;
	height: number;
	mime: string;
}

export function isSourceSafe(source: Uint8Array): boolean {
	if (source.byteLength > MAX_SOURCE_BYTES) return false;
	const info = probeSource(source);
	if (!info) return false;
	const pixels = info.width * info.height;
	return pixels > 0 && pixels <= MAX_DECODE_PIXELS;
}

function probeSource(source: Uint8Array): ProbeResult | null {
	try {
		const info = imageSize(source);
		if (!info.width || !info.height) return null;
		const mime = imageTypeToMime(info.type ?? '');
		return { width: info.width, height: info.height, mime };
	} catch {
		return null;
	}
}

async function encodeAvifWithinBudget(
	source: Uint8Array,
	pixelSteps: number[],
	qualitySteps: number[],
	maxBytes: number,
): Promise<{ data: Uint8Array; width: number; height: number } | null> {
	if (!isSourceSafe(source)) return null;
	let sharpFn: SharpFn;
	try {
		sharpFn = await getSharp();
	} catch {
		return null;
	}
	const input = Buffer.from(source);
	for (const pixels of pixelSteps) {
		for (const quality of qualitySteps) {
			try {
				const { data, info } = await sharpFn(input, { limitInputPixels: MAX_DECODE_PIXELS })
					.rotate()
					.resize(pixels, pixels, { fit: 'inside', withoutEnlargement: true })
					.avif({ quality })
					.toBuffer({ resolveWithObject: true });
				if (data.byteLength <= maxBytes) {
					return {
						data: new Uint8Array(data),
						width: info.width,
						height: info.height,
					};
				}
			} catch {
				return null;
			}
		}
	}
	return null;
}

export const imageCodec = {
	async prepareFull(source: Uint8Array): Promise<PreparedImage | null> {
		const encoded = await encodeAvifWithinBudget(
			source,
			FULL_PIXELS_STEPS(MAX_FULL_PIXELS),
			FULL_QUALITY_STEPS,
			MAX_FULL_BYTES,
		);
		if (!encoded) return null;
		return { ...encoded, mime: 'image/avif' };
	},

	async makeThumbnail(source: Uint8Array, budgetBytes: number): Promise<PreparedThumb | null> {
		if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) return null;
		return encodeAvifWithinBudget(
			source,
			THUMB_PIXELS_STEPS(MAX_THUMB_PIXELS),
			THUMB_QUALITY_STEPS,
			budgetBytes,
		);
	},

	probe(source: Uint8Array): ProbeResult | null {
		return probeSource(source);
	},
};

function imageTypeToMime(type: string): string {
	switch (type) {
		case 'png':
			return 'image/png';
		case 'jpg':
		case 'jpeg':
			return 'image/jpeg';
		case 'webp':
			return 'image/webp';
		case 'gif':
			return 'image/gif';
		case 'avif':
			return 'image/avif';
		case 'heic':
		case 'heif':
			return 'image/heic';
		case 'svg':
			return 'image/svg+xml';
		default:
			return 'application/octet-stream';
	}
}
