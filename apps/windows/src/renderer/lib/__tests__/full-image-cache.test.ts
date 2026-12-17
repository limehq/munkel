import { afterEach, describe, expect, it } from 'bun:test';
import {
	MAX_CACHE_ENTRIES,
	clearFullImageCache,
	fullImageCacheHas,
	getFullImageCacheEntry,
	pruneFullImageCache,
	setFullImageCacheEntry,
} from '../full-image-cache';

describe('full-image-cache', () => {
	afterEach(() => {
		clearFullImageCache();
	});

	it('caps stored entries at MAX_CACHE_ENTRIES and evicts the least recently used entry', () => {
		for (let i = 0; i < MAX_CACHE_ENTRIES; i++) {
			setFullImageCacheEntry(`img-${i}`, { data: `d-${i}`, mime: 'image/avif' });
		}

		// Touch img-0 so img-1 becomes the oldest/LRU entry.
		expect(getFullImageCacheEntry('img-0')).toEqual({ data: 'd-0', mime: 'image/avif' });

		setFullImageCacheEntry('img-extra', { data: 'd-extra', mime: 'image/avif' });

		expect(fullImageCacheHas('img-1')).toBe(false);
		expect(fullImageCacheHas('img-0')).toBe(true);
		expect(fullImageCacheHas('img-extra')).toBe(true);
	});

	it('pruneFullImageCache removes entries not in liveIds', () => {
		setFullImageCacheEntry('keep', { data: 'k', mime: 'image/avif' });
		setFullImageCacheEntry('drop', { data: 'd', mime: 'image/avif' });

		pruneFullImageCache(new Set(['keep']));

		expect(fullImageCacheHas('keep')).toBe(true);
		expect(fullImageCacheHas('drop')).toBe(false);
	});
});
