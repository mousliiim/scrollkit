/** Popup readiness (status rendered, launch button enabled), old vs new, CPU throttled 4×. */
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { EXTENSION_PATH, launchExtension } from '../e2e/support/extension';

const variant = process.env.SCROLLKIT_BENCH === 'old' ? 'old' : 'new';
const extension = variant === 'new' ? EXTENSION_PATH : path.join(process.env.SCROLLKIT_BASELINE ?? '', 'extension');

test('popup readiness', async () => {
  const session = await launchExtension(extension);
  const samples: number[] = [];
  for (let round = 0; round < 9; round++) {
    const page = await session.context.newPage();
    const cdp = await session.context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    const started = Date.now();
    await page.goto(`chrome-extension://${session.extensionId}/${variant === 'new' ? 'popup.html' : 'popup/index.html'}`);
    await expect(page.locator('#launch')).toBeEnabled();
    samples.push(Date.now() - started);
    await page.close();
  }
  await session.close();
  console.log(variant, 'popupReadyMs', [...samples].sort((a, b) => a - b)[4]);
});
