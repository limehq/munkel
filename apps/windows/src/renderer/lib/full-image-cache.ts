export type FullImageCacheEntry = { data: string; mime: string };

export const MAX_CACHE_ENTRIES = 64;

const cache = new Map<string, FullImageCacheEntry>();

export function getFullImageCacheEntry(id: string): FullImageCacheEntry | undefined {
	const entry = cache.get(id);
	if (entry !== undefined) {
		cache.delete(id);
		cache.set(id, entry);
	}
	return entry;
}

export function setFullImageCacheEntry(id: string, entry: FullImageCacheEntry): void {
	if (cache.has(id)) {
		cache.delete(id);
	} else if (cache.size >= MAX_CACHE_ENTRIES) {
		const oldestKey = cache.keys().next().value;
		if (oldestKey !== undefined) {
			cache.delete(oldestKey);
		}
	}
	cache.set(id, entry);
}

export function pruneFullImageCache(liveIds: Set<string>): void {
	for (const id of cache.keys()) {
		if (!liveIds.has(id)) cache.delete(id);
	}
}

export function fullImageCacheHas(id: string): boolean {
	return cache.has(id);
}

export function clearFullImageCache(): void {
	cache.clear();
}
