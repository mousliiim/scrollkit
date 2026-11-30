/**
 * Generates the demonstration clips used by the screenshot suite (tests/screenshots): abstract, procedurally
 * drawn scenes recorded from a canvas with Playwright (VP8/WebM). They contain no third-party footage, no
 * people and no real data.
 *
 *   node tools/make-demo-media.mjs [output-folder]      (default: test-results/demo-media)
 */
import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const SCENES = {
  ridge: { width: 540, height: 960 },
  lights: { width: 540, height: 960 },
  waves: { width: 540, height: 960 },
  studio: { width: 960, height: 540 },
};

/** Canvas drawing of every scene, evaluated in the page. `t` is in seconds. */
const DRAW = `
const scenes = {
  ridge(c, w, h, t) {
    const sky = c.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#1c2228'); sky.addColorStop(.55, '#59636b'); sky.addColorStop(1, '#c9c4ba');
    c.fillStyle = sky; c.fillRect(0, 0, w, h);
    c.fillStyle = 'rgba(255,244,225,.85)'; c.beginPath(); c.arc(w * .68, h * .42 - t * 6, 38, 0, 7); c.fill();
    const layers = ['#3d454c', '#2b3137', '#1b1f23', '#0f1214'];
    layers.forEach((color, i) => {
      c.fillStyle = color; c.beginPath(); c.moveTo(0, h);
      for (let x = 0; x <= w; x += 6) {
        const y = h * (.5 + i * .11) + Math.sin(x / (90 - i * 12) + i * 2 + t * (.15 + i * .08)) * (34 - i * 4)
          + Math.sin(x / 37 + i) * 9;
        c.lineTo(x, y);
      }
      c.lineTo(w, h); c.fill();
    });
  },
  lights(c, w, h, t) {
    const bg = c.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#0d0d10'); bg.addColorStop(1, '#1d1a17'); c.fillStyle = bg; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 46; i++) {
      const x = (Math.sin(i * 12.9) * .5 + .5) * w + Math.sin(t * .6 + i) * 18;
      const y = ((i * 97) % h + t * (12 + (i % 5) * 6)) % h;
      const r = 10 + (i % 7) * 7;
      const g = c.createRadialGradient(x, y, 0, x, y, r);
      const warm = i % 3 === 0 ? '255,214,160' : i % 3 === 1 ? '255,240,225' : '190,205,220';
      g.addColorStop(0, 'rgba(' + warm + ',.55)'); g.addColorStop(1, 'rgba(' + warm + ',0)');
      c.fillStyle = g; c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    }
  },
  waves(c, w, h, t) {
    c.fillStyle = '#0e1517'; c.fillRect(0, 0, w, h);
    for (let i = 0; i < 26; i++) {
      c.strokeStyle = 'rgba(' + (150 + i * 3) + ',' + (190 + i * 2) + ',' + (195 + i) + ',' + (.18 + i * .025) + ')';
      c.lineWidth = 2; c.beginPath();
      for (let x = 0; x <= w; x += 5) {
        const y = h * .18 + i * h * .028 + Math.sin(x / 70 + t * 1.2 + i * .45) * (10 + i * 1.4);
        x ? c.lineTo(x, y) : c.moveTo(x, y);
      }
      c.stroke();
    }
  },
  studio(c, w, h, t) {
    const bg = c.createLinearGradient(0, 0, w, h);
    bg.addColorStop(0, '#151515'); bg.addColorStop(1, '#0a0a0a'); c.fillStyle = bg; c.fillRect(0, 0, w, h);
    const tones = ['#5a5a5a', '#9a9a9a', '#e6e6e6'];
    tones.forEach((tone, i) => {
      c.save(); c.translate(w * .5 + (i - 1) * 70, h * .5 + (1 - i) * 36 + Math.sin(t + i) * 8);
      c.transform(1, -.275, 0, 1, 0, 0); c.fillStyle = tone;
      c.beginPath(); c.roundRect(-150, -90, 300, 180, 26); c.fill(); c.restore();
    });
    c.fillStyle = '#111'; c.beginPath(); c.moveTo(w * .5 + 40, h * .5 - 28); c.lineTo(w * .5 + 40, h * .5 + 44);
    c.lineTo(w * .5 + 100, h * .5 + 2); c.fill();
  },
};
`;

export async function makeDemoMedia(output = fileURLToPath(new URL('../test-results/demo-media/', import.meta.url))) {
  await mkdir(output, { recursive: true });
  const missing = Object.keys(SCENES).filter(name => !existsSync(path.join(output, `${name}.webm`)));
  if (!missing.length) return output;
  const browser = await chromium.launch();
  try {
    for (const name of missing) {
      const { width, height } = SCENES[name];
      const directory = path.join(output, `${name}-recording`);
      const context = await browser.newContext({
        viewport: { width, height },
        recordVideo: { dir: directory, size: { width, height } },
      });
      const page = await context.newPage();
      await page.setContent(`<body style="margin:0;background:#000"><canvas width="${width}" height="${height}"></canvas><script>
        ${DRAW}
        const canvas = document.querySelector('canvas'); const c = canvas.getContext('2d'); const start = performance.now();
        (function frame(now) {
          const t = (now - start) / 1000; scenes['${name}'](c, ${width}, ${height}, t);
          c.font = '600 15px system-ui, sans-serif'; c.fillStyle = 'rgba(255,255,255,.55)';
          c.fillText('Demo clip · generated', 18, ${height} - 20);
          requestAnimationFrame(frame);
        })(start);
      </script></body>`);
      await page.waitForTimeout(5000);
      const video = page.video();
      await context.close();
      if (video) await rename(await video.path(), path.join(output, `${name}.webm`));
      await rm(directory, { recursive: true, force: true });
    }
  } finally {
    await browser.close();
  }
  return output;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const folder = await makeDemoMedia(process.argv[2] ? path.resolve(process.argv[2]) : undefined);
  console.log(`Demo media in ${path.relative(process.cwd(), folder) || '.'}`);
}
