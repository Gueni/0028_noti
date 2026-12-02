// Renders the PNG app icons from public/icon.svg (run: npm run icons)
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
const svg = readFileSync(new URL('../public/icon.svg', import.meta.url));
const out = (n) => new URL('../public/' + n, import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
for (const s of [192, 512]) await sharp(svg).resize(s, s).png().toFile(out(`icon-${s}.png`));
// Maskable: icon on a full-bleed background with safe-zone padding.
const inner = await sharp(svg).resize(360, 360).png().toBuffer();
await sharp({ create: { width: 512, height: 512, channels: 4, background: '#4f46e5' } })
  .composite([{ input: inner, top: 76, left: 76 }]).png().toFile(out('icon-maskable-512.png'));
// Viewer: same icon on a dark tile so the two apps are easy to tell apart.
for (const s of [192, 512]) {
  const i = await sharp(svg).resize(Math.round(s * 0.78)).png().toBuffer();
  const pad = Math.round(s * 0.11);
  await sharp({ create: { width: s, height: s, channels: 4, background: '#16181d' } })
    .composite([{ input: i, top: pad, left: pad }]).png().toFile(out(`viewer-${s}.png`));
}
console.log('icons written');
