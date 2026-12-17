import sharp from 'sharp';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const svgPath = path.join(__dirname, '../assets/logo.svg');
const outDir = path.join(__dirname, '../assets');

const sizes = [16, 24, 32, 48];

function buildBadgeOverlaySvg(size) {
	return Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="${size}" height="${size}">` +
			`<circle cx="51" cy="13" r="11" fill="#0a0d11"/>` +
			`<circle cx="51" cy="13" r="8.5" fill="#0a84ff"/>` +
			`</svg>`,
	);
}

for (const size of sizes) {
	const baseBuffer = await sharp(svgPath, { density: (size / 24) * 72 * 4 })
		.resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
		.png()
		.toBuffer();

	const outName = size === 16 ? 'tray-icon.png' : `tray-icon-${size}.png`;
	await sharp(baseBuffer).png().toFile(path.join(outDir, outName));
	console.log(`rendered ${outName}`);

	const badgeName = size === 16 ? 'tray-icon-badge.png' : `tray-icon-badge-${size}.png`;
	await sharp(baseBuffer)
		.composite([{ input: buildBadgeOverlaySvg(size) }])
		.png()
		.toFile(path.join(outDir, badgeName));
	console.log(`rendered ${badgeName}`);
}
