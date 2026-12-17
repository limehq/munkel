export type UrlToken =
	| { type: 'text'; text: string }
	| { type: 'url'; url: string };

const URL_PATTERN = /https?:\/\/[^\s<>"'`]+/gi;
const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', "'", '"', '}']);
const BIDI_OR_FORMAT_REGEX = /\p{Cf}/u;

function trimTrailingUrlPunctuation(raw: string): { url: string; trailing: string } {
	let openParen = 0;
	let closeParen = 0;
	let openBracket = 0;
	let closeBracket = 0;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i]!;
		if (ch === '(') openParen += 1;
		else if (ch === ')') closeParen += 1;
		else if (ch === '[') openBracket += 1;
		else if (ch === ']') closeBracket += 1;
	}
	let end = raw.length;
	while (end > 0) {
		const ch = raw[end - 1]!;
		if (TRAILING_PUNCTUATION.has(ch)) {
			end -= 1;
			continue;
		}
		if (ch === ')' && closeParen > openParen) {
			closeParen -= 1;
			end -= 1;
			continue;
		}
		if (ch === ']' && closeBracket > openBracket) {
			closeBracket -= 1;
			end -= 1;
			continue;
		}
		break;
	}
	return {
		url: raw.slice(0, end),
		trailing: raw.slice(end),
	};
}

function isValidHttpUrl(candidate: string): boolean {
	if (BIDI_OR_FORMAT_REGEX.test(candidate)) return false;
	try {
		const parsed = new URL(candidate);
		return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname.length > 0;
	} catch {
		return false;
	}
}

function pushText(tokens: UrlToken[], text: string): void {
	if (!text) return;
	const last = tokens[tokens.length - 1];
	if (last && last.type === 'text') {
		last.text += text;
	} else {
		tokens.push({ type: 'text', text });
	}
}

export function tokenizeUrls(text: string): UrlToken[] {
	if (!text) return [];
	const tokens: UrlToken[] = [];
	let lastIndex = 0;
	URL_PATTERN.lastIndex = 0;

	let match: RegExpExecArray | null;
	while ((match = URL_PATTERN.exec(text)) !== null) {
		const start = match.index;
		const raw = match[0];
		pushText(tokens, text.slice(lastIndex, start));
		const { url, trailing } = trimTrailingUrlPunctuation(raw);
		if (!BIDI_OR_FORMAT_REGEX.test(raw) && isValidHttpUrl(url)) {
			tokens.push({ type: 'url', url });
			pushText(tokens, trailing);
		} else {
			pushText(tokens, raw);
		}
		lastIndex = start + raw.length;
	}

	pushText(tokens, text.slice(lastIndex));
	return tokens;
}
