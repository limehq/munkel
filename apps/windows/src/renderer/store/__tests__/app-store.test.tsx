import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppProvider, useAppStore } from '../app-store';
import type { GitHubLoginState, StateUpdate, UpdateState } from '../../../shared/types';

function createStoreElectronApi(getStateImpl?: () => Promise<StateUpdate>) {
	let stateCb: ((update: StateUpdate) => void) | null = null;
	let githubCb: ((state: GitHubLoginState) => void) | null = null;
	let updateCb: ((state: UpdateState) => void) | null = null;
	let relayErrorCb: ((message: string) => void) | null = null;
	const removed: string[] = [];

	return {
		removed,
		api: {
			getState:
				getStateImpl ??
				(() => Promise.resolve({ identity: { memberId: 'm-1', displayName: 'Initial' }, circles: [] })),
			onStateUpdate: (cb: (update: StateUpdate) => void) => {
				stateCb = cb;
				return () => {
					removed.push('state');
					stateCb = null;
				};
			},
			onGitHubLoginState: (cb: (state: GitHubLoginState) => void) => {
				githubCb = cb;
				return () => {
					removed.push('github');
					githubCb = null;
				};
			},
			onUpdateState: (cb: (state: UpdateState) => void) => {
				updateCb = cb;
				return () => {
					removed.push('update');
					updateCb = null;
				};
			},
			onRelayError: (cb: (message: string) => void) => {
				relayErrorCb = cb;
				return () => {
					removed.push('relayError');
					relayErrorCb = null;
				};
			},
		},
		emitState: (u: StateUpdate) => stateCb?.(u),
		emitGitHub: (g: GitHubLoginState) => githubCb?.(g),
		emitUpdate: (u: UpdateState) => updateCb?.(u),
		emitRelayError: (msg: string) => relayErrorCb?.(msg),
	};
}

describe('AppProvider and useAppStore', () => {
	let tree: ReactTestRenderer | null = null;
	const hadWindow = 'window' in globalThis;
	const originalWindow = (globalThis as { window?: unknown }).window;

	afterEach(async () => {
		if (tree) {
			await act(async () => {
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

	it('throws when useAppStore is called outside AppProvider', () => {
		function BadConsumer() {
			useAppStore();
			return null;
		}
		const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
		try {
			expect(() => create(<BadConsumer />)).toThrow('useAppStore must be used inside <AppProvider>');
		} finally {
			errorSpy.mockRestore();
		}
	});

	it('handles getState() rejection cleanly without throwing unhandled rejection', async () => {
		const harness = createStoreElectronApi(() => Promise.reject(new Error('ipc offline')));
		(globalThis as { window: unknown }).window = { electronAPI: harness.api };
		const errorSpy = spyOn(console, 'error').mockImplementation(() => {});
		let latest: ReturnType<typeof useAppStore> | null = null;

		function Consumer() {
			latest = useAppStore();
			return null;
		}

		try {
			await act(async () => {
				tree = create(
					<AppProvider>
						<Consumer />
					</AppProvider>,
				);
				await Promise.resolve();
				await Promise.resolve();
			});
			expect(errorSpy).toHaveBeenCalled();
			expect(latest!.state.identity).toBeNull();
			expect(latest!.state.circles).toEqual([]);
		} finally {
			errorSpy.mockRestore();
		}
	});

	it('applies push updates, manages relayError, and cleans up all IPC listeners on unmount', async () => {
		const harness = createStoreElectronApi();
		(globalThis as { window: unknown }).window = { electronAPI: harness.api };
		let latest: ReturnType<typeof useAppStore> | null = null;

		function Consumer() {
			latest = useAppStore();
			return null;
		}

		await act(async () => {
			tree = create(
				<AppProvider>
					<Consumer />
				</AppProvider>,
			);
			await Promise.resolve();
		});
		expect(latest!.state.identity?.displayName).toBe('Initial');

		await act(async () => {
			harness.emitState({
				identity: { memberId: 'm-1', displayName: 'Updated' },
				circles: [],
			});
			harness.emitGitHub({ phase: 'fetching' });
			harness.emitUpdate({ phase: 'available', version: '1.2.3' });
			harness.emitRelayError('Relay auth failed');
		});

		expect(latest!.state.identity?.displayName).toBe('Updated');
		expect(latest!.state.githubLoginState).toEqual({ phase: 'fetching' });
		expect(latest!.state.updateState).toEqual({ phase: 'available', version: '1.2.3' });
		expect(latest!.relayError).toBe('Relay auth failed');

		await act(async () => {
			latest!.clearRelayError();
		});
		expect(latest!.relayError).toBeNull();

		await act(async () => {
			tree!.unmount();
		});
		tree = null;
		expect(harness.removed).toEqual(['state', 'github', 'update', 'relayError']);
	});
});
