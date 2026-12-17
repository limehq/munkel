import { describe, expect, it } from 'bun:test';
import { tokenizeUrls } from '../url-tokens';

describe('tokenizeUrls', () => {
	it('returns empty array for empty text and a single text token when no URLs exist', () => {
		expect(tokenizeUrls('')).toEqual([]);
		expect(tokenizeUrls('hello world')).toEqual([{ type: 'text', text: 'hello world' }]);
	});

	it('splits http and https URLs into clickable url tokens while preserving surrounding text', () => {
		expect(tokenizeUrls('check https://munkel.app/docs and http://localhost:3000/status ok')).toEqual([
			{ type: 'text', text: 'check ' },
			{ type: 'url', url: 'https://munkel.app/docs' },
			{ type: 'text', text: ' and ' },
			{ type: 'url', url: 'http://localhost:3000/status' },
			{ type: 'text', text: ' ok' },
		]);
	});

	it('strips unbalanced trailing punctuation while preserving balanced parentheses inside URLs', () => {
		expect(tokenizeUrls('see (https://en.wikipedia.org/wiki/Foo_(bar)).')).toEqual([
			{ type: 'text', text: 'see (' },
			{ type: 'url', url: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
			{ type: 'text', text: ').' },
		]);

		expect(tokenizeUrls('Done: https://example.com/a, https://example.com/b!')).toEqual([
			{ type: 'text', text: 'Done: ' },
			{ type: 'url', url: 'https://example.com/a' },
			{ type: 'text', text: ', ' },
			{ type: 'url', url: 'https://example.com/b' },
			{ type: 'text', text: '!' },
		]);
	});

	it('does not linkify URLs containing Bidi override or zero-width format characters', () => {
		const bidiText = 'Check https://munkel.app/\u202eevil.exe now';
		expect(tokenizeUrls(bidiText)).toEqual([{ type: 'text', text: bidiText }]);

		const zwspText = 'Check https://munkel.app/\u200bpath now';
		expect(tokenizeUrls(zwspText)).toEqual([{ type: 'text', text: zwspText }]);
	});

	it('handles thousands of trailing closing parentheses in linear time', () => {
		const trailing = ')'.repeat(3000);
		const input = `https://example.com/path${trailing}`;
		const start = performance.now();
		const tokens = tokenizeUrls(input);
		const elapsedMs = performance.now() - start;

		expect(tokens).toEqual([
			{ type: 'url', url: 'https://example.com/path' },
			{ type: 'text', text: trailing },
		]);
		expect(elapsedMs).toBeLessThan(100);
	});
});
