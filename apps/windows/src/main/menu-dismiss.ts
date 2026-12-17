import type { GitHubLoginPhase } from '../shared/types';
import { debugGuard } from './logger';

export const MENU_TOGGLE_GUARD_MS = 200;

export function isGitHubLoginActive(phase: GitHubLoginPhase): boolean {
	return phase === 'requesting' || phase === 'awaiting' || phase === 'fetching';
}

export interface DismissSuppressionInput {
	githubLoginActive: boolean;
	devToolsOpen: boolean;
	isDev: boolean;
}

export function isDismissSuppressed({
	githubLoginActive,
	devToolsOpen,
	isDev,
}: DismissSuppressionInput): boolean {
	return githubLoginActive || (isDev && devToolsOpen);
}

export interface MenuReopenInput {
	visible: boolean;
	lastHideWasBlur: boolean;
	hiddenByBlurAt: number;
	now: number;
	guardMs?: number;
}

export function shouldReopenMenu({
	visible,
	lastHideWasBlur,
	hiddenByBlurAt,
	now,
	guardMs = MENU_TOGGLE_GUARD_MS,
}: MenuReopenInput): boolean {
	if (visible) return false;
	const insideGuard = lastHideWasBlur && now - hiddenByBlurAt < guardMs;
	debugGuard('shouldReopenMenu: visible=', visible, 'lastHideWasBlur=', lastHideWasBlur, 'delta=', now - hiddenByBlurAt, 'insideGuard=', insideGuard);
	return !insideGuard;
}
