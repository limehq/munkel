import { useEffect, useState } from 'react';
import type { IncomingImage } from '../../shared/types';
import { normalizeSafeImageMime } from '../../shared/image-mime';

export interface ImagePreviewOverlayProps {
	previewImageID: string;
	image: IncomingImage;
	fullDataBase64: string | null;
	mime?: string;
	failed: boolean;
	notchHeight: number;
}

const MIN_FITTED_DIMENSION_PX = 80;
const MIN_GUTTER_PX = 24;

export function fittedPreviewSize(
	image: Pick<IncomingImage, 'width' | 'height'>,
	available: { width: number; height: number },
	notchHeight: number,
): { width: number; height: number } {
	const w = Math.max(image.width, 1);
	const h = Math.max(image.height, 1);
	const gutter = Math.max(notchHeight, MIN_GUTTER_PX);
	const maxW = Math.max(MIN_FITTED_DIMENSION_PX, available.width - 2 * gutter);
	const maxH = Math.max(MIN_FITTED_DIMENSION_PX, available.height - 2 * gutter);
	const scale = Math.min(maxW / w, maxH / h, 1);
	return { width: Math.max(1, w * scale), height: Math.max(1, h * scale) };
}

export default function ImagePreviewOverlay({
	previewImageID,
	image,
	fullDataBase64,
	mime = 'image/avif',
	failed,
	notchHeight,
}: ImagePreviewOverlayProps) {
	const [available, setAvailable] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));

	useEffect(() => {
		const onResize = () => setAvailable({ width: window.innerWidth, height: window.innerHeight });
		window.addEventListener('resize', onResize);
		return () => window.removeEventListener('resize', onResize);
	}, []);

	const size = fittedPreviewSize(image, available, notchHeight);
	const loading = !fullDataBase64 && !failed;
	const resolvedMime = fullDataBase64 ? normalizeSafeImageMime(mime) : 'image/avif';
	const src = `data:${resolvedMime};base64,${fullDataBase64 ?? image.thumb}`;

	return (
		<div className="image-preview-overlay" data-testid="image-preview-overlay">
			<div className="image-preview-backdrop" />
			<div key={previewImageID} className="image-preview-card" style={{ width: size.width, height: size.height }}>
				<img className="image-preview-card-img" src={src} alt="" />
				{loading && <div className="image-preview-spinner" data-testid="image-preview-spinner" aria-hidden="true" />}
				{failed && !fullDataBase64 && (
					<div className="image-preview-fail" data-testid="image-preview-fail" role="img" aria-label="Failed to load full-resolution image">
						⚠
					</div>
				)}
			</div>
		</div>
	);
}
