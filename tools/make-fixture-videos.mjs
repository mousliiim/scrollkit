/**
 * Generates the small test clips in tests/fixtures/media by recording an animated canvas with
 * Playwright (VP8/WebM). Run only when the fixtures need to change: `node tools/make-fixture-videos.mjs`.
 */
import { mkdir, rename, rm } from 'node:fs/promises';
import { chromium } from '@playwright/test';

const output = new URL('../tests/fixtures/media/', import.meta.url).pathname;
const clips = [
  ['clip-a', '#2f6fdf'],
  ['clip-b', '#d9482b'],
  ['clip-c', '#2a9d5b'],
];

await mkdir(output, { recursive: true });
const browser = await chromium.launch();
for (const [name, color] of clips) {
  const directory = `${output}${name}-recording`;
  const context = await browser.newContext({
    viewport: { width: 320, height: 568 },
    recordVideo: { dir: directory, size: { width: 320, height: 568 } },
  });
  const page = await context.newPage();
  await page.setContent(`<body style="margin:0;background:${color}"><canvas width="320" height="568"></canvas><script>
    const canvas = document.querySelector('canvas'); const context = canvas.getContext('2d'); const start = performance.now();
    (function draw(now) { const t = (now - start) / 1000; context.fillStyle = '${color}'; context.fillRect(0, 0, 320, 568);
      context.fillStyle = '#fff'; context.font = 'bold 64px sans-serif'; context.fillText(t.toFixed(1), 70, 300);
      context.fillRect((t * 80) % 320, 420, 40, 40); requestAnimationFrame(draw); })(start);
  </script></body>`);
  await page.waitForTimeout(4000);
  const video = page.video();
  await context.close();
  await rename(await video.path(), `${output}${name}.webm`);
  await rm(directory, { recursive: true, force: true });
}
await browser.close();
console.log('tests/fixtures/media: clip-a.webm, clip-b.webm, clip-c.webm');
