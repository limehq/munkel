export type SafeImageMime = 'image/avif' | 'image/gif';

export function normalizeSafeImageMime(mime: unknown): SafeImageMime {
	return mime === 'image/gif' ? 'image/gif' : 'image/avif';
}
