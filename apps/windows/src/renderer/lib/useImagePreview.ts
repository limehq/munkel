import { useCallback, useEffect, useRef, useState } from 'react';
import {
	INITIAL_IMAGE_PREVIEW_STATE,
	PREVIEW_DEBOUNCE_MS,
	clearPreview,
	commitPreview,
	endPreview,
	requestPreview,
	type ImagePreviewState,
} from './image-preview-state';

export interface UseImagePreviewReturn {
	previewImageID: string | null;
	hoveredImageID: string | null;
	requestPreview: (id: string) => void;
	endPreview: (id: string) => void;
	clearPreview: () => void;
}

export function useImagePreview(): UseImagePreviewReturn {
	const [state, setState] = useState<ImagePreviewState>(INITIAL_IMAGE_PREVIEW_STATE);
	const stateRef = useRef<ImagePreviewState>(INITIAL_IMAGE_PREVIEW_STATE);
	const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

	const cancelDebounce = useCallback(() => {
		if (debounceTimer.current) {
			clearTimeout(debounceTimer.current);
			debounceTimer.current = null;
		}
	}, []);

	const request = useCallback(
		(id: string) => {
			cancelDebounce();
			const result = requestPreview(stateRef.current, id);
			stateRef.current = result.state;
			setState(result.state);
			if (result.scheduleDebounce) {
				debounceTimer.current = setTimeout(() => {
					debounceTimer.current = null;
					const committed = commitPreview(stateRef.current, id);
					stateRef.current = committed;
					setState(committed);
				}, PREVIEW_DEBOUNCE_MS);
			}
		},
		[cancelDebounce],
	);

	const end = useCallback(
		(id: string) => {
			cancelDebounce();
			const next = endPreview(stateRef.current, id);
			stateRef.current = next;
			setState(next);
		},
		[cancelDebounce],
	);

	const clear = useCallback(() => {
		cancelDebounce();
		const next = clearPreview(stateRef.current);
		stateRef.current = next;
		setState(next);
	}, [cancelDebounce]);

	useEffect(() => cancelDebounce, [cancelDebounce]);

	return {
		previewImageID: state.previewImageID,
		hoveredImageID: state.hoveredImageID,
		requestPreview: request,
		endPreview: end,
		clearPreview: clear,
	};
}
