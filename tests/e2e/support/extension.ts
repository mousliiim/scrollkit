/** Launches Chromium with an unpacked extension in a fresh persistent profile. */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type BrowserContext, chromium, type Worker } from '@playwright/test';

/** The extension under test: the e2e build by default, or any unpacked folder (baseline comparisons). */
export const EXTENSION_PATH =
  process.env.SCROLLKIT_EXTENSION_PATH ?? path.resolve(import.meta.dirname, '../../../apps/extension/dist/chrome-mv3-e2e');

export interface ExtensionSession {
  context: BrowserContext;
  extensionId: string;
  worker: Worker;
  close(): Promise<void>;
}

export async function launchExtension(extensionPath = EXTENSION_PATH): Promise<ExtensionSession> {
  const profile = mkdtempSync(path.join(os.tmpdir(), 'scrollkit-e2e-'));
  const context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    viewport: { width: 1440, height: 900 },
    args: [
      `--disable-extensions-except=${extensionPath}`,
      `--load-extension=${extensionPath}`,
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  return {
    context,
    extensionId,
    worker,
    async close() {
      await context.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}
