import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import ImagePreviewOverlay, { fittedPreviewSize } from '../ImagePreviewOverlay';

describe('ImagePreviewOverlay', () => {
	let tree: ReactTestRenderer | null = null;
	const hadWindow = 'window' in globalThis;
	const originalWindow = (globalThis as { window?: unknown }).window;
	let resizeListeners: Array<() => void> = [];
	let removedListeners: Array<() => void> = [];

	beforeEach(() => {
		resizeListeners = [];
		removedListeners = [];
		(globalThis as { window: unknown }).window = {
			innerWidth: 1200,
			innerHeight: 800,
			addEventListener: (type: string, fn: () => void) => {
				if (type === 'resize') resizeListeners.push(fn);
			},
			removeEventListener: (type: string, fn: () => void) => {
				if (type === 'resize') {
					removedListeners.push(fn);
					resizeListeners = resizeListeners.filter((existing) => existing !== fn);
				}
			},
		};
	});

	afterEach(() => {
		if (tree) {
			act(() => {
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

	it('fits large images within available bounds minus gutter and caps small images at 1x', () => {
		expect(fittedPreviewSize({ width: 2000, height: 1000 }, { width: 1000, height: 800 }, 40)).toEqual({
			width: 920,
			height: 460,
		});
		expect(fittedPreviewSize({ width: 120, height: 90 }, { width: 1000, height: 800 }, 40)).toEqual({
			width: 120,
			height: 90,
		});
		expect(fittedPreviewSize({ width: 400, height: 200 }, { width: 100, height: 100 }, 40)).toEqual({
			width: 80,
			height: 40,
		});
	});

	it('shows thumbnail avif and loading spinner while waiting for full image bytes', () => {
		act(() => {
			tree = create(
				<ImagePreviewOverlay
					previewImageID="img-1"
					image={{ id: 'img-1', thumb: 'THUMB_B64', width: 200, height: 150 }}
					fullDataBase64={null}
					failed={false}
					notchHeight={44}
				/>,
			);
		});

		const img = tree!.root.findByType('img');
		expect(img.props.src).toBe('data:image/avif;base64,THUMB_B64');
		expect(tree!.root.findByProps({ 'data-testid': 'image-preview-spinner' })).toBeTruthy();
	});

	it('uses image/gif data URI when fullDataBase64 is present with mime image/gif and image/avif otherwise', () => {
		act(() => {
			tree = create(
				<ImagePreviewOverlay
					previewImageID="gif-1"
					image={{ id: 'gif-1', thumb: 'THUMB_GIF', width: 200, height: 150, mime: 'image/gif' }}
					fullDataBase64="FULL_GIF_B64"
					mime="image/gif"
					failed={false}
					notchHeight={44}
				/>,
			);
		});

		expect(tree!.root.findByType('img').props.src).toBe('data:image/gif;base64,FULL_GIF_B64');
		expect(tree!.root.findAllByProps({ 'data-testid': 'image-preview-spinner' })).toHaveLength(0);

		act(() => {
			tree!.update(
				<ImagePreviewOverlay
					previewImageID="avif-1"
					image={{ id: 'avif-1', thumb: 'THUMB_AVIF', width: 200, height: 150 }}
					fullDataBase64="FULL_AVIF_B64"
					failed={false}
					notchHeight={44}
				/>,
			);
		});

		expect(tree!.root.findByType('img').props.src).toBe('data:image/avif;base64,FULL_AVIF_B64');
	});

	it('renders the failure indicator when failed is true and full image data is absent', () => {
		act(() => {
			tree = create(
				<ImagePreviewOverlay
					previewImageID="bad-1"
					image={{ id: 'bad-1', thumb: 'THUMB_BAD', width: 200, height: 150 }}
					fullDataBase64={null}
					failed={true}
					notchHeight={44}
				/>,
			);
		});

		expect(tree!.root.findByProps({ 'data-testid': 'image-preview-fail' })).toBeTruthy();
		expect(tree!.root.findAllByProps({ 'data-testid': 'image-preview-spinner' })).toHaveLength(0);
	});

	it('updates card size on window resize and removes the resize listener on unmount', () => {
		act(() => {
			tree = create(
				<ImagePreviewOverlay
					previewImageID="resize-1"
					image={{ id: 'resize-1', thumb: 'THUMB', width: 2000, height: 1000 }}
					fullDataBase64={null}
					failed={false}
					notchHeight={40}
				/>,
			);
		});

		expect(resizeListeners).toHaveLength(1);
		const card = () => tree!.root.findByProps({ className: 'image-preview-card' });
		expect(card().props.style).toEqual({ width: 1120, height: 560 });

		(globalThis as { window: { innerWidth: number; innerHeight: number } }).window.innerWidth = 600;
		(globalThis as { window: { innerWidth: number; innerHeight: number } }).window.innerHeight = 400;
		act(() => {
			resizeListeners[0]!();
		});
		expect(card().props.style).toEqual({ width: 520, height: 260 });

		const registered = resizeListeners[0]!;
		act(() => {
			tree!.unmount();
		});
		tree = null;
		expect(removedListeners).toEqual([registered]);
		expect(resizeListeners).toHaveLength(0);
	});
});
