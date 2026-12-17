export interface ClipboardImageLike {
	isEmpty(): boolean;
	getSize(): { width: number; height: number };
	toPNG(): Uint8Array;
}

export const CLIPBOARD_TEMP_PREFIX = 'munkel-clipboard-';

export const CLIPBOARD_TEMP_DIR_PREFIX = 'munkel-clipboard-dir-';

export interface ClipboardTempDir {
	ensure(): Promise<string>;
	current(): string | null;
	reset(expectedDir?: string): void;
	dirs(): ReadonlySet<string>;
}

export function createClipboardTempDir(deps: {
	tmpdir(): string;
	join(...parts: string[]): string;
	mkdtemp(prefix: string): Promise<string>;
}): ClipboardTempDir {
	let dir: string | null = null;
	let pending: Promise<string> | null = null;
	const createdDirs = new Set<string>();
	return {
		ensure() {
			if (dir !== null) return Promise.resolve(dir);
			pending ??= deps
				.mkdtemp(deps.join(deps.tmpdir(), CLIPBOARD_TEMP_DIR_PREFIX))
				.then((created) => {
					dir = created;
					createdDirs.add(created);
					return created;
				})
				.finally(() => {
					pending = null;
				});
			return pending;
		},
		current: () => dir,
		reset(expectedDir?: string) {
			if (expectedDir === undefined || dir === expectedDir) {
				dir = null;
			}
		},
		dirs: () => createdDirs,
	};
}

export const MAX_CLIPBOARD_PIXELS = 8 * 2048 * 2048;

export interface SaveClipboardImageDeps {
	ensureDir(): Promise<string>;
	resetDir?(expectedDir?: string): void;
	join(...parts: string[]): string;
	writeFile(path: string, data: Uint8Array): Promise<void>;
	uniqueSuffix?(): string;
}

export async function saveClipboardImageToTemp(
	image: ClipboardImageLike,
	deps: SaveClipboardImageDeps,
): Promise<string | null> {
	if (image.isEmpty()) return null;

	const { width, height } = image.getSize();
	if (
		!Number.isFinite(width) ||
		!Number.isFinite(height) ||
		width <= 0 ||
		height <= 0 ||
		width * height > MAX_CLIPBOARD_PIXELS
	) {
		console.warn(
			`[munkel] rejected clipboard image paste: ${width}×${height} exceeds the ${MAX_CLIPBOARD_PIXELS}-pixel cap`,
		);
		return null;
	}

	const suffix = deps.uniqueSuffix?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
	const filename = `${CLIPBOARD_TEMP_PREFIX}${suffix}.png`;
	let bytes: Uint8Array = new Uint8Array();
	let lastDir: string | undefined;
	const attempt = async (): Promise<string> => {
		const dir = await deps.ensureDir();
		lastDir = dir;
		const tempPath = deps.join(dir, filename);
		await deps.writeFile(tempPath, bytes);
		return tempPath;
	};
	try {
		bytes = image.toPNG();
		try {
			return await attempt();
		} catch (err) {
			if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT' || !deps.resetDir) throw err;
			deps.resetDir(lastDir);
			return await attempt();
		}
	} catch (err) {
		console.error('[munkel] failed to save clipboard image to temp file:', err);
		return null;
	}
}

export function isClipboardTempPath(filePath: string): boolean {
	const base = filePath.split(/[/\\]/).pop() ?? '';
	return base.startsWith(CLIPBOARD_TEMP_PREFIX) && base.endsWith('.png');
}

export interface CleanupDeps {
	unlink(path: string): Promise<void>;
	rootDir?: () => string | null;
	rootDirs?: () => Iterable<string>;
	resolve(...parts: string[]): string;
	sep: string;
}

function resolveAllowedRoots(deps: {
	rootDir?: () => string | null;
	rootDirs?: () => Iterable<string>;
	resolve(...parts: string[]): string;
}): string[] {
	const roots: string[] = [];
	if (deps.rootDirs) {
		for (const dir of deps.rootDirs()) {
			if (dir) roots.push(deps.resolve(dir));
		}
	}
	const current = deps.rootDir?.();
	if (current) {
		const resolved = deps.resolve(current);
		if (!roots.includes(resolved)) roots.push(resolved);
	}
	return roots;
}

export async function cleanupClipboardTempPaths(
	paths: string[],
	ownedTempPaths: Set<string>,
	deps: CleanupDeps,
): Promise<void> {
	const roots = resolveAllowedRoots(deps);
	if (roots.length === 0) return;
	for (const path of paths) {
		if (!ownedTempPaths.has(path)) continue;
		if (!isClipboardTempPath(path)) continue;
		const resolved = deps.resolve(path);
		if (!roots.some((root) => resolved.startsWith(root + deps.sep))) continue;
		try {
			await deps.unlink(path);
			ownedTempPaths.delete(path);
		} catch (err) {
			console.warn('[munkel] failed to delete clipboard temp file (quit cleanup / startup sweep will retry):', err);
		}
	}
}

export async function discardClipboardTempPath(
	filePath: string,
	ownedTempPaths: Set<string>,
	deps: CleanupDeps,
): Promise<boolean> {
	if (typeof filePath !== 'string' || filePath.length === 0) return false;
	const roots = resolveAllowedRoots(deps);
	if (roots.length === 0) return false;
	if (!ownedTempPaths.has(filePath)) return false;
	if (!isClipboardTempPath(filePath)) return false;
	const resolved = deps.resolve(filePath);
	if (!roots.some((root) => resolved.startsWith(root + deps.sep))) return false;
	try {
		await deps.unlink(filePath);
		ownedTempPaths.delete(filePath);
		return true;
	} catch (err) {
		if ((err as NodeJS.ErrnoException | undefined)?.code === 'ENOENT') {
			ownedTempPaths.delete(filePath);
			return false;
		}
		console.warn('[munkel] failed to discard clipboard temp file:', err);
		return false;
	}
}

export const MAX_OWNED_CLIPBOARD_TEMP_PATHS = 200;

export function addOwnedClipboardTempPath(ownedTempPaths: Set<string>, tempPath: string): void {
	if (ownedTempPaths.size >= MAX_OWNED_CLIPBOARD_TEMP_PATHS && !ownedTempPaths.has(tempPath)) {
		const oldest = ownedTempPaths.values().next().value;
		if (oldest !== undefined) ownedTempPaths.delete(oldest);
	}
	ownedTempPaths.add(tempPath);
}

export interface QuitCleanupDeps {
	unlinkSync(path: string): void;
	rmdirSync(path: string): void;
	resolve(...parts: string[]): string;
	sep: string;
}

export function removeOwnedClipboardTempFilesSync(
	ownedTempPaths: Set<string>,
	privateDir: string | Iterable<string> | null,
	deps: QuitCleanupDeps,
): void {
	if (privateDir === null) return;
	const dirs = typeof privateDir === 'string' ? [privateDir] : [...privateDir];
	if (dirs.length === 0) return;
	const roots = dirs.map((dir) => deps.resolve(dir));
	for (const path of [...ownedTempPaths]) {
		if (!isClipboardTempPath(path)) continue;
		const resolved = deps.resolve(path);
		if (!roots.some((root) => resolved.startsWith(root + deps.sep))) continue;
		try {
			deps.unlinkSync(path);
			ownedTempPaths.delete(path);
		} catch (err) {
			console.warn('[munkel] failed to delete clipboard temp file at quit (startup sweep will retry):', err);
		}
	}
	for (const dir of dirs) {
		try {
			deps.rmdirSync(dir);
		} catch {
		}
	}
}

export const SWEEP_MIN_AGE_MS = 60 * 60 * 1000;

export async function sweepClipboardTempFiles(deps: {
	tmpdir(): string;
	join(...parts: string[]): string;
	readdir(path: string): Promise<string[]>;
	stat(path: string): Promise<{ mtimeMs: number }>;
	lstat(path: string): Promise<{ isDirectory(): boolean }>;
	unlink(path: string): Promise<void>;
	rmdir(path: string): Promise<void>;
	now?(): number;
}): Promise<void> {
	const now = deps.now ?? (() => Date.now());
	const isStale = async (fullPath: string): Promise<boolean> => {
		const { mtimeMs } = await deps.stat(fullPath);
		return now() - mtimeMs >= SWEEP_MIN_AGE_MS;
	};
	let names: string[];
	try {
		names = await deps.readdir(deps.tmpdir());
	} catch {
		return;
	}
	for (const name of names) {
		const fullPath = deps.join(deps.tmpdir(), name);
		try {
			if (isClipboardTempPath(name)) {
				if (await isStale(fullPath)) await deps.unlink(fullPath);
			} else if (name.startsWith(CLIPBOARD_TEMP_DIR_PREFIX) && (await deps.lstat(fullPath)).isDirectory()) {
				await sweepPrivateDir(fullPath);
			}
		} catch {
		}
	}

	async function sweepPrivateDir(dir: string): Promise<void> {
		const dirWasStale = await isStale(dir);
		for (const fileName of await deps.readdir(dir)) {
			if (!isClipboardTempPath(fileName)) continue;
			const filePath = deps.join(dir, fileName);
			try {
				if (await isStale(filePath)) await deps.unlink(filePath);
			} catch {
			}
		}
		if (dirWasStale) await deps.rmdir(dir);
	}
}
