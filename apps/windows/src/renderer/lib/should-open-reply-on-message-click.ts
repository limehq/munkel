export interface ShouldOpenReplyParams {
	replying: boolean;
	hasTextSelection: boolean;
	pointerMovedPx: number;
	dragThresholdPx?: number;
}

const DEFAULT_DRAG_THRESHOLD_PX = 6;

export function shouldOpenReplyOnMessageClick(params: ShouldOpenReplyParams): boolean {
	if (params.replying) return false;
	if (params.hasTextSelection) return false;
	if (params.pointerMovedPx > (params.dragThresholdPx ?? DEFAULT_DRAG_THRESHOLD_PX)) return false;
	return true;
}
