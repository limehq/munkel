import { useEffect, useState } from 'react';
import type { PresenceStatus } from '../../shared/types';

export const AVATAR_PULSE_DURATION_MS = 900;

const palettes: [string, string][] = [
	['#f56a6a', '#d93069'],
	['#5ba6fa', '#3857eb'],
	['#66d99e', '#1a9376'],
	['#fab74f', '#ea6b2e'],
	['#bf84fa', '#7a3fe0'],
	['#57d6dc', '#2980b8'],
];

export function getAvatarPalette(name: string): [string, string] {
	let hash = 0xcbf29ce484222325n;
	for (const byte of new TextEncoder().encode(name)) {
		hash ^= BigInt(byte);
		hash = (hash * 0x00000100000001b3n) & 0xffffffffffffffffn;
	}
	return palettes[Number(hash % BigInt(palettes.length))];
}

export function getInitials(name: string): string {
	return name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0])
		.join('')
		.toUpperCase();
}

interface AvatarProps {
	name: string;
	size?: number;
	isEveryone?: boolean;
	imageBase64?: string;
	imageURL?: string;
	status?: PresenceStatus;
	pulse?: boolean;
	pulseDurationMs?: number;
}

function statusColor(status: PresenceStatus): string {
	switch (status) {
		case 'online':
			return '#34c759';
		case 'dnd':
			return '#ff9f0a';
		case 'away':
			return '#ff453a';
	}
}

export function Avatar({
	name,
	size = 34,
	isEveryone = false,
	imageBase64,
	imageURL,
	status,
	pulse = false,
	pulseDurationMs = AVATAR_PULSE_DURATION_MS,
}: AvatarProps) {
	const [from, to] = getAvatarPalette(name);
	const dotSize = Math.max(7, Math.round(size * 0.34));
	const [urlFailed, setUrlFailed] = useState(false);
	const [base64Failed, setBase64Failed] = useState(false);
	const [pulsing, setPulsing] = useState(pulse);

	useEffect(() => {
		setUrlFailed(false);
	}, [imageURL]);

	useEffect(() => {
		setBase64Failed(false);
	}, [imageBase64]);

	useEffect(() => {
		if (!pulsing) return;
		const timer = setTimeout(() => setPulsing(false), pulseDurationMs);
		return () => clearTimeout(timer);
	}, []);

	const activeSrc =
		!urlFailed && imageURL
			? imageURL
			: !base64Failed && imageBase64
				? `data:image/jpeg;base64,${imageBase64}`
				: null;

	return (
		<div
			className={pulsing ? 'avatar avatar-pulse' : 'avatar'}
			style={{
				width: size,
				height: size,
				fontSize: size * 0.38,
				background: isEveryone ? 'rgba(255,255,255,0.12)' : `linear-gradient(135deg, ${from}, ${to})`,
				position: 'relative',
			}}
		>
			{isEveryone ? (
				'👥'
			) : activeSrc ? (
				<img
					className="avatar-image"
					src={activeSrc}
					alt={name}
					onError={() => {
						if (!urlFailed && imageURL) {
							setUrlFailed(true);
						} else {
							setBase64Failed(true);
						}
					}}
				/>
			) : (
				getInitials(name)
			)}
			{status && (
				<span
					className="avatar-status-dot"
					style={{
						position: 'absolute',
						bottom: 0,
						right: 0,
						width: dotSize,
						height: dotSize,
						borderRadius: '50%',
						background: statusColor(status),
						border: `2px solid rgba(30,30,30,0.9)`,
					}}
				/>
			)}
		</div>
	);
}
