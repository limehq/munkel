export interface ImagePreviewState {
	hoveredImageID: string | null;
	previewImageID: string | null;
}

export const INITIAL_IMAGE_PREVIEW_STATE: ImagePreviewState = {
	hoveredImageID: null,
	previewImageID: null,
};

export const PREVIEW_DEBOUNCE_MS = 180;

export interface RequestPreviewResult {
	state: ImagePreviewState;
	scheduleDebounce: boolean;
}

export function requestPreview(state: ImagePreviewState, id: string): RequestPreviewResult {
	if (state.previewImageID !== null) {
		return { state: { hoveredImageID: id, previewImageID: id }, scheduleDebounce: false };
	}
	return { state: { hoveredImageID: id, previewImageID: state.previewImageID }, scheduleDebounce: true };
}

export function commitPreview(state: ImagePreviewState, id: string): ImagePreviewState {
	if (state.hoveredImageID !== id) return state;
	return { ...state, previewImageID: id };
}

export function endPreview(state: ImagePreviewState, id: string): ImagePreviewState {
	return {
		hoveredImageID: state.hoveredImageID === id ? null : state.hoveredImageID,
		previewImageID: state.previewImageID === id ? null : state.previewImageID,
	};
}

export function clearPreview(_state: ImagePreviewState): ImagePreviewState {
	return { hoveredImageID: null, previewImageID: null };
}
