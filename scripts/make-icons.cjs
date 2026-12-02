// Renders Raju's app icons (SVG -> PNG) with Playwright's Chromium.
// Run once after changing the design:  node scripts/make-icons.cjs
// Needs Playwright (not a project dependency): npm i -g playwright && npx playwright install chromium
const path = require('node:path');
const { chromium } = require('playwright');

const BUBBLE = 'M136 132h240a40 40 0 0 1 40 40v128a40 40 0 0 1-40 40H262l-74 58v-58h-52a40 40 0 0 1-40-40V172a40 40 0 0 1 40-40z';
const CHECK = 'M190 236l46 46 92-92';
const GRADIENT = '<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ff922b"/><stop offset="1" stop-color="#e8590c"/></linearGradient></defs>';
const mark = `<path d="${BUBBLE}" fill="#fff"/><path d="${CHECK}" fill="none" stroke="#e8590c" stroke-width="36" stroke-linecap="round" stroke-linejoin="round"/>`;

const icons = {
  // Rounded square, for browsers and the install prompt.
  'icon': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${GRADIENT}<rect width="512" height="512" rx="112" fill="url(#g)"/>${mark}</svg>`,
  // Full-bleed with the mark inside the safe zone, for Android adaptive icons.
  'maskable': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">${GRADIENT}<rect width="512" height="512" fill="url(#g)"/><g transform="translate(256 256) scale(0.74) translate(-256 -265)">${mark}</g></svg>`,
  // White silhouette on transparent background, for the Android status bar.
  'badge': `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><defs><mask id="m"><rect width="512" height="512" fill="#fff"/><path d="${CHECK}" fill="none" stroke="#000" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"/></mask></defs><g transform="translate(256 256) scale(1.12) translate(-256 -265)"><path d="${BUBBLE}" fill="#fff" mask="url(#m)"/></g></svg>`,
};

const outputs = [
  ['icon', 192, 'icon-192.png', true],
  ['icon', 512, 'icon-512.png', true],
  ['maskable', 512, 'maskable-512.png', false],
  ['maskable', 180, 'apple-touch-icon.png', false],
  ['badge', 96, 'badge-96.png', true],
];

(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, size, file, transparent] of outputs) {
    await page.setViewportSize({ width: size, height: size });
    await page.setContent(
      `<html><body style="margin:0;background:transparent">${icons[name].replace('<svg ', `<svg width="${size}" height="${size}" `)}</body></html>`,
    );
    await page.screenshot({ path: path.join(__dirname, '..', 'public', 'icons', file), omitBackground: transparent });
    console.log('wrote', file);
  }
  await browser.close();
})();
