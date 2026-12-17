import { afterEach, describe, it, expect, mock } from 'bun:test';
import {
	imageCodec,
	isSourceSafe,
	isCanvasDecodeAvailable,
	MAX_FULL_BYTES,
	MAX_FULL_PIXELS,
	MAX_THUMB_PIXELS,
	MAX_THUMB_BYTES,
	ALBUM_THUMB_BUDGET,
	MAX_IMAGES_PER_MESSAGE,
	MAX_SOURCE_BYTES,
	MAX_DECODE_PIXELS,
	perThumbBudget,
} from '../image-codec';

/**
 * Hand-crafted minimum-viable PNG — 4×4 RGB pixels. Used for the
 * pure-JS probe path so we can exercise `image-size` without a canvas.
 * Real PNG: 8-byte signature + IHDR + IDAT + IEND.
 *
 * `imageCodec.prepareFull` / `makeThumbnail` need `OffscreenCanvas` +
 * `createImageBitmap` (Electron renderer) and are covered by the
 * `windows-ci` follow-up branch; see Risks in the plan file.
 */

// Solid-color scanlines: filter=0 + RGB per pixel.
function makeSolidPng(width: number, height: number, r: number, g: number, b: number): Uint8Array {
	const rowSize = 1 + width * 3;
	const raw = new Uint8Array(rowSize * height);
	for (let y = 0; y < height; y++) {
		raw[y * rowSize] = 0; // filter: none
		for (let x = 0; x < width; x++) {
			const off = y * rowSize + 1 + x * 3;
			raw[off + 0] = r & 0xff;
			raw[off + 1] = g & 0xff;
			raw[off + 2] = b & 0xff;
		}
	}
	return pngWrap(width, height, raw);
}

function pngWrap(width: number, height: number, raw: Uint8Array): Uint8Array {
	// Lazy imports so the test file doesn't fail to load in environments
	// without node:zlib (e.g. some bundlers). Bun:test always has it.
	const { deflateSync } = require('node:zlib') as typeof import('node:zlib');
	const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	const ihdr = new Uint8Array(13);
	const v = new DataView(ihdr.buffer);
	v.setUint32(0, width);
	v.setUint32(4, height);
	ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
	const idat = new Uint8Array(deflateSync(raw));
	return concat([
		sig,
		chunk('IHDR', ihdr),
		chunk('IDAT', idat),
		chunk('IEND', new Uint8Array(0)),
	]);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
	const len = u32be(data.length);
	const typeBytes = new TextEncoder().encode(type);
	const crc = u32be(crc32(concat([typeBytes, data])));
	return concat([len, typeBytes, data, crc]);
}

function u32be(n: number): Uint8Array {
	const b = new Uint8Array(4);
	new DataView(b.buffer).setUint32(0, n >>> 0, false);
	return b;
}

function concat(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((s, p) => s + p.length, 0);
	const out = new Uint8Array(total);
	let off = 0;
	for (const p of parts) { out.set(p, off); off += p.length; }
	return out;
}

// Standard CRC-32 (polynomial 0xEDB88320).
const CRC_TABLE: number[] = (() => {
	const t: number[] = [];
	for (let n = 0; n < 256; n++) {
		let c = n;
		for (let k = 0; k < 8; k++) c = (c & 1) ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
		t.push(c >>> 0);
	}
	return t;
})();

function crc32(buf: Uint8Array): number {
	let c = 0xffffffff;
	for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}

describe('imageCodec constants (mirror ImageCodec.swift)', () => {
	it('MAX_FULL_BYTES = 2 MiB', () => expect(MAX_FULL_BYTES).toBe(2 * 1024 * 1024));
	it('MAX_FULL_PIXELS = 2048', () => expect(MAX_FULL_PIXELS).toBe(2048));
	it('MAX_THUMB_BYTES = 12 KiB', () => expect(MAX_THUMB_BYTES).toBe(12 * 1024));
	it('MAX_THUMB_PIXELS = 256', () => expect(MAX_THUMB_PIXELS).toBe(256));
	it('ALBUM_THUMB_BUDGET = 16 KiB', () => expect(ALBUM_THUMB_BUDGET).toBe(16_384));
	it('MAX_IMAGES_PER_MESSAGE = 8', () => expect(MAX_IMAGES_PER_MESSAGE).toBe(8));
});

describe('perThumbBudget (mirror AppPayload.perThumbBudget)', () => {
	it('1-image album gets the full 16 KiB', () => expect(perThumbBudget(1)).toBe(16_384));
	it('8-image album splits evenly with no floor', () => expect(perThumbBudget(8)).toBe(2_048));
	it('floors at 1_200 for very large albums', () => expect(perThumbBudget(64)).toBe(1_200));
	it('clamps to ≥1 image', () => expect(perThumbBudget(0)).toBe(16_384));
});

describe('imageCodec.probe', () => {
	it('returns pixel dimensions for a known PNG', () => {
		const png = makeSolidPng(64, 32, 0x33, 0x66, 0x99);
		const info = imageCodec.probe(png);
		expect(info).not.toBeNull();
		expect(info!.width).toBe(64);
		expect(info!.height).toBe(32);
		expect(info!.mime).toBe('image/png');
	});

	it('returns null for undecodable bytes', () => {
		const junk = new Uint8Array([0, 1, 2, 3, 4, 5]);
		expect(imageCodec.probe(junk)).toBeNull();
	});

	it('returns null for an empty buffer', () => {
		expect(imageCodec.probe(new Uint8Array(0))).toBeNull();
	});
});

describe('isSourceSafe', () => {
	it('accepts a normal PNG within byte and pixel limits', () => {
		const png = makeSolidPng(64, 64, 0xff, 0x00, 0x00);
		expect(isSourceSafe(png)).toBe(true);
	});

	it('rejects a PNG whose declared dimensions exceed MAX_DECODE_PIXELS', () => {
		const side = Math.ceil(Math.sqrt(MAX_DECODE_PIXELS)) + 1;
		const png = makeSolidPng(side, side, 0x00, 0x00, 0x00);
		expect(isSourceSafe(png)).toBe(false);
	});

	it('rejects an oversized byte buffer', () => {
		const huge = new Uint8Array(MAX_SOURCE_BYTES + 1);
		expect(isSourceSafe(huge)).toBe(false);
	});

	it('rejects undecodable bytes', () => {
		expect(isSourceSafe(new Uint8Array([0, 1, 2, 3]))).toBe(false);
	});

	it('rejects a zero-byte buffer', () => {
		expect(isSourceSafe(new Uint8Array(0))).toBe(false);
	});
});

describe('imageCodec pipeline', () => {
	if (isCanvasDecodeAvailable()) {
		it.skip('prepareFull returns an AVIF within MAX_FULL_BYTES (Electron renderer only)', async () => {});
		it.skip('makeThumbnail produces a ≤256px AVIF within the per-album budget (Electron renderer only)', async () => {});
	} else {
		it('prepareFull returns null when canvas decode is unavailable', async () => {
			const png = makeSolidPng(64, 64, 0xff, 0x00, 0x00);
			const result = await imageCodec.prepareFull(png);
			expect(result).toBeNull();
		});

		it('makeThumbnail returns null when canvas decode is unavailable', async () => {
			const png = makeSolidPng(64, 64, 0xff, 0x00, 0x00);
			const result = await imageCodec.makeThumbnail(png, MAX_THUMB_BYTES);
			expect(result).toBeNull();
		});
	}
});

describe('isCanvasDecodeAvailable', () => {
	it('reflects whether OffscreenCanvas and createImageBitmap are defined', () => {
		const expected =
			typeof createImageBitmap === 'function' && typeof OffscreenCanvas === 'function';
		expect(isCanvasDecodeAvailable()).toBe(expected);
	});
});

describe('imageCodec bitmap cleanup and avifReady recovery', () => {
	const origCreateImageBitmap = globalThis.createImageBitmap;
	const origOffscreenCanvas = globalThis.OffscreenCanvas;
	let encodeObserver: ((imageData: ImageData, opts: { quality: number }) => void) | undefined;

	afterEach(() => {
		globalThis.createImageBitmap = origCreateImageBitmap;
		globalThis.OffscreenCanvas = origOffscreenCanvas;
		encodeObserver = undefined;
	});

	it('resets avifReady when init fails and always closes ImageBitmap in finally', async () => {
		let initCalls = 0;
		let closeCalls = 0;

		mock.module('@jsquash/avif/encode', () => ({
			default: async (imageData: ImageData, opts: { quality: number }) => {
				encodeObserver?.(imageData, opts);
				return new Uint8Array([1, 2, 3, 4]).buffer;
			},
			init: async () => {
				initCalls += 1;
				if (initCalls === 1) {
					throw new Error('wasm init failed');
				}
			},
		}));

		globalThis.createImageBitmap = (async () =>
			({
				width: 64,
				height: 64,
				close: () => {
					closeCalls += 1;
				},
			}) as unknown as ImageBitmap) as typeof createImageBitmap;

		globalThis.OffscreenCanvas = class {
			constructor(public width: number, public height: number) {}
			getContext() {
				return {
					drawImage: () => {},
					getImageData: () => ({
						width: this.width,
						height: this.height,
						data: new Uint8ClampedArray(this.width * this.height * 4),
					}),
				};
			}
		} as unknown as typeof OffscreenCanvas;

		const png = makeSolidPng(64, 64, 0x11, 0x22, 0x33);

		await expect(imageCodec.prepareFull(png)).rejects.toThrow('wasm init failed');
		expect(closeCalls).toBe(1);

		const prepared = await imageCodec.prepareFull(png);
		expect(initCalls).toBe(2);
		expect(closeCalls).toBe(2);
		expect(prepared).not.toBeNull();
		expect(prepared?.mime).toBe('image/avif');
	});

	it('passes 0..100 quality steps and never upscales small images', async () => {
		const recordedQualities: number[] = [];
		const recordedSizes: Array<{ width: number; height: number }> = [];

		encodeObserver = (imageData, opts) => {
			recordedQualities.push(opts.quality);
			recordedSizes.push({ width: imageData.width, height: imageData.height });
		};

		globalThis.createImageBitmap = (async () =>
			({
				width: 64,
				height: 32,
				close: () => {},
			}) as unknown as ImageBitmap) as typeof createImageBitmap;

		globalThis.OffscreenCanvas = class {
			constructor(public width: number, public height: number) {}
			getContext() {
				return {
					drawImage: () => {},
					getImageData: () => ({
						width: this.width,
						height: this.height,
						data: new Uint8ClampedArray(this.width * this.height * 4),
					}),
				};
			}
		} as unknown as typeof OffscreenCanvas;

		const smallPng = makeSolidPng(64, 32, 0x11, 0x22, 0x33);
		const full = await imageCodec.prepareFull(smallPng);
		expect(full).not.toBeNull();
		expect(full!.width).toBe(64);
		expect(full!.height).toBe(32);

		const thumb = await imageCodec.makeThumbnail(smallPng, MAX_THUMB_BYTES);
		expect(thumb).not.toBeNull();
		expect(thumb!.width).toBe(64);
		expect(thumb!.height).toBe(32);

		expect(recordedQualities).toEqual([70, 60]);
		expect(recordedQualities.every((q) => q > 1 && q <= 100)).toBe(true);
		expect(recordedSizes).toEqual([
			{ width: 64, height: 32 },
			{ width: 64, height: 32 },
		]);
	});

	it('downscales images larger than maxPixels while preserving aspect ratio', async () => {
		let bitmapWidth = 4096;
		let bitmapHeight = 2048;
		globalThis.createImageBitmap = (async () =>
			({
				width: bitmapWidth,
				height: bitmapHeight,
				close: () => {},
			}) as unknown as ImageBitmap) as typeof createImageBitmap;

		globalThis.OffscreenCanvas = class {
			constructor(public width: number, public height: number) {}
			getContext() {
				return {
					drawImage: () => {},
					getImageData: () => ({
						width: this.width,
						height: this.height,
						data: new Uint8ClampedArray(this.width * this.height * 4),
					}),
				};
			}
		} as unknown as typeof OffscreenCanvas;

		const png = makeSolidPng(64, 32, 0xaa, 0xbb, 0xcc);
		const full = await imageCodec.prepareFull(png);
		expect(full).not.toBeNull();
		expect(full!.width).toBe(MAX_FULL_PIXELS);
		expect(full!.height).toBe(MAX_FULL_PIXELS / 2);

		const thumb = await imageCodec.makeThumbnail(png, MAX_THUMB_BYTES);
		expect(thumb).not.toBeNull();
		expect(thumb!.width).toBe(MAX_THUMB_PIXELS);
		expect(thumb!.height).toBe(MAX_THUMB_PIXELS / 2);
	});
});