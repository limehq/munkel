const groupPalette = [
	'#3b82f6',
	'#a855f7',
	'#ec4899',
	'#14b8a6',
	'#eab308',
	'#6366f1',
	'#10b981',
	'#92400e',
] as const;

export function getCircleColor(index: number): string {
	const n = groupPalette.length;
	return groupPalette[((index % n) + n) % n];
}