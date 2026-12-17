import type { BrowserWindow } from 'electron';
import { fileURLToPath, pathToFileURL } from 'node:url';

interface NormalizedTarget {
	origin: string;
	pathname: string;
	search: string;
	hash: string;
}

export interface SessionCspLike {
	webRequest: {
		onHeadersReceived: (
			listener: (
				details: { responseHeaders?: Record<string, string | string[]> },
				callback: (response: { responseHeaders?: Record<string, string | string[]> }) => void,
			) => void,
		) => void;
	};
}

const PRODUCTION_CSP =
	"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.githubusercontent.com; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'";

function normalizeNavigationTarget(rawUrl: string): NormalizedTarget | null {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol === 'file:') {
			if (parsed.host !== '') return null;
			if (parsed.pathname.startsWith('//')) return null;
			const filePath = fileURLToPath(parsed);
			if (process.platform === 'win32' && filePath.startsWith('\\\\')) return null;
			const fileUrl = pathToFileURL(filePath);
			let pathname = fileUrl.pathname;
			if (process.platform === 'win32') {
				pathname = pathname.replace(/^\/([a-z]):/i, (_, drive: string) => `/${drive.toUpperCase()}:`);
			}
			return {
				origin: 'file://',
				pathname,
				search: parsed.search,
				hash: parsed.hash,
			};
		}
		if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
			return {
				origin: parsed.origin,
				pathname: parsed.pathname,
				search: parsed.search,
				hash: parsed.hash,
			};
		}
		return null;
	} catch {
		return null;
	}
}

export function isAllowedNavigation(targetUrl: string, allowedUrl: string): boolean {
	const target = normalizeNavigationTarget(targetUrl);
	const allowed = normalizeNavigationTarget(allowedUrl);
	if (!target || !allowed) return false;
	return (
		target.origin === allowed.origin &&
		target.pathname === allowed.pathname &&
		target.search === allowed.search &&
		target.hash === allowed.hash
	);
}

export function hardenWindowNavigation(win: BrowserWindow, allowedUrl: string): void {
	win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
	const guardNavigation = (
		event: { preventDefault: () => void; url?: string },
		legacyUrl?: string,
	): void => {
		const targetUrl = typeof event.url === 'string' ? event.url : (legacyUrl ?? '');
		if (!isAllowedNavigation(targetUrl, allowedUrl)) {
			event.preventDefault();
		}
	};
	win.webContents.on('will-navigate', guardNavigation);
	win.webContents.on('will-frame-navigate', guardNavigation);
	win.webContents.on('will-redirect', guardNavigation);
}

export function buildRendererCsp(devServerUrl?: string): string {
	if (!devServerUrl) return PRODUCTION_CSP;
	try {
		const parsed = new URL(devServerUrl);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return PRODUCTION_CSP;
		}
		const devOrigin = parsed.origin;
		const wsOrigin = `${parsed.protocol === 'https:' ? 'wss://' : 'ws://'}${parsed.host}`;
		return `default-src 'self'; script-src 'self' 'unsafe-inline' ${devOrigin}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.githubusercontent.com; connect-src 'self' ${devOrigin} ${wsOrigin}; frame-src 'none'; object-src 'none'; base-uri 'none'`;
	} catch {
		return PRODUCTION_CSP;
	}
}

export function installRendererCsp(sessionLike: SessionCspLike, devServerUrl?: string): void {
	const csp = buildRendererCsp(devServerUrl);
	sessionLike.webRequest.onHeadersReceived((details, callback) => {
		const responseHeaders: Record<string, string | string[]> = {};
		if (details.responseHeaders) {
			for (const [key, value] of Object.entries(details.responseHeaders)) {
				if (key.toLowerCase() !== 'content-security-policy') {
					responseHeaders[key] = value;
				}
			}
		}
		responseHeaders['Content-Security-Policy'] = [csp];
		callback({ responseHeaders });
	});
}
