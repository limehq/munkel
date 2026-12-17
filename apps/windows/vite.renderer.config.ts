import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { buildRendererCsp } from './src/main/window-security';

function cspMetaPlugin(): Plugin {
	return {
		name: 'munkel-renderer-csp-meta',
		apply: 'build',
		transformIndexHtml() {
			return [
				{
					tag: 'meta',
					attrs: {
						'http-equiv': 'Content-Security-Policy',
						content: buildRendererCsp(),
					},
					injectTo: 'head-prepend',
				},
			];
		},
	};
}

export default defineConfig({
	root: path.resolve('src/renderer'),
	base: './',
	server: {
		// dev.mjs picks the first free port from VITE_DEV_PORT (default 5174).
		port: Number(process.env.VITE_DEV_PORT ?? 5174),
		strictPort: false,
	},
	build: {
		target: 'es2022',
		outDir: path.resolve('dist/renderer'),
		emptyOutDir: true,
	},
	plugins: [react(), cspMetaPlugin()],
});
