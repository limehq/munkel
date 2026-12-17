export const MAX_MESSAGE_CHARS = 2048;

export function clampMessageText(text: string): string {
	if (text.length <= MAX_MESSAGE_CHARS) return text;

	if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
		const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
		let result = '';
		let count = 0;
		for (const { segment } of segmenter.segment(text)) {
			if (count >= MAX_MESSAGE_CHARS) break;
			result += segment;
			count += 1;
		}
		return result;
	}

	let end = MAX_MESSAGE_CHARS;
	const code = text.charCodeAt(end - 1);
	if (code >= 0xd800 && code <= 0xdbff) end -= 1;
	return text.slice(0, end);
}
