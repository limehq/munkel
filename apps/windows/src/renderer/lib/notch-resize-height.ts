import type { NotchPhase } from './notch-phase';

export const NOTCH_COLLAPSED_HEIGHT_PX = 56;

export function resolveNotchResizeHeight(args: {
	offsetHeight: number;
	historyLength: number;
	phase: NotchPhase;
	reopening: boolean;
	replyOpen: boolean;
	collapsedHeightPx?: number;
}): number {
	const collapsedPx = args.collapsedHeightPx ?? NOTCH_COLLAPSED_HEIGHT_PX;
	const collapsed =
		args.historyLength > 0 &&
		!args.reopening &&
		!args.replyOpen &&
		(args.phase === 'peek' || args.phase === 'retracted');
	return collapsed ? collapsedPx : args.offsetHeight;
}
