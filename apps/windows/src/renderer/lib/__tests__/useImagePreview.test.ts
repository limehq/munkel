import { describe, expect, it, beforeEach, afterEach } from 'bun:test';
import React from 'react';
import { create, act } from 'react-test-renderer';
import { useImagePreview } from '../useImagePreview';
import { FakeTimers } from '../../../test-support/fake-timers';

function renderHook<T>(useHook: () => T) {
	const result = { current: null as T };
	function TestComponent() {
		result.current = useHook();
		return null;
	}
	const root = create(React.createElement(TestComponent));
	return { result, unmount: () => root.unmount() };
}

describe('useImagePreview', () => {
	let timers: FakeTimers;

	beforeEach(() => {
		timers = new FakeTimers();
		timers.install();
	});

	afterEach(() => {
		timers.restore();
	});

	it('starts with no hovered/previewed image', () => {
		const { result } = renderHook(useImagePreview);
		expect(result.current.hoveredImageID).toBeNull();
		expect(result.current.previewImageID).toBeNull();
	});

	it('sets hoveredImageID immediately on requestPreview, but only shows the preview card after the 180ms debounce', () => {
		const { result } = renderHook(useImagePreview);

		act(() => {
			result.current.requestPreview('img-1');
		});
		expect(result.current.hoveredImageID).toBe('img-1');
		expect(result.current.previewImageID).toBeNull();

		act(() => {
			timers.advance(179);
		});
		expect(result.current.previewImageID).toBeNull();

		act(() => {
			timers.advance(1);
		});
		expect(result.current.previewImageID).toBe('img-1');
	});

	it('does not show the preview if the pointer leaves before the debounce fires', () => {
		const { result } = renderHook(useImagePreview);

		act(() => {
			result.current.requestPreview('img-1');
		});
		act(() => {
			result.current.endPreview('img-1');
		});
		act(() => {
			timers.advance(180);
		});

		expect(result.current.hoveredImageID).toBeNull();
		expect(result.current.previewImageID).toBeNull();
	});

	it('hands off to a second image instantly (no debounce) once a card is already showing', () => {
		const { result } = renderHook(useImagePreview);

		act(() => {
			result.current.requestPreview('img-1');
			timers.advance(180);
		});
		expect(result.current.previewImageID).toBe('img-1');

		act(() => {
			result.current.requestPreview('img-2');
		});
		expect(result.current.previewImageID).toBe('img-2');
		expect(result.current.hoveredImageID).toBe('img-2');
	});

	it('endPreview is owner-checked: leaving a stale (already-superseded) id does not clear the current preview', () => {
		const { result } = renderHook(useImagePreview);

		act(() => {
			result.current.requestPreview('img-1');
			timers.advance(180);
			result.current.requestPreview('img-2');
		});
		expect(result.current.previewImageID).toBe('img-2');

		act(() => {
			result.current.endPreview('img-1');
		});
		expect(result.current.previewImageID).toBe('img-2');
	});

	it('clearPreview hard-resets both fields and cancels any pending debounce', () => {
		const { result } = renderHook(useImagePreview);

		act(() => {
			result.current.requestPreview('img-1');
		});
		act(() => {
			result.current.clearPreview();
		});
		act(() => {
			timers.advance(200);
		});

		expect(result.current.hoveredImageID).toBeNull();
		expect(result.current.previewImageID).toBeNull();
	});

	it('does not throw or leak a setState-after-unmount when the debounce timer is pending at unmount', () => {
		const { result, unmount } = renderHook(useImagePreview);

		act(() => {
			result.current.requestPreview('img-1');
		});
		unmount();

		expect(() => timers.advance(200)).not.toThrow();
	});
});
