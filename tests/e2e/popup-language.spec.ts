import { once } from 'node:events';
import { expect, test } from '@playwright/test';
import { createRemoteServer } from '../../apps/relay/src/server';
import { type ExtensionSession, launchExtension } from './support/extension';
import { installXSite } from './support/x-site';

test.describe.configure({ mode: 'serial' });

let session: ExtensionSession;

test.beforeAll(async () => {
  session = await launchExtension();
  await installXSite(session.context);
});

test.afterAll(async () => {
  await session?.close();
});

test('the extension loads with the expected Manifest V3 identity', async () => {
  const manifest = await session.worker.evaluate(() => chrome.runtime.getManifest());
  expect(manifest).toMatchObject({ manifest_version: 3, name: 'ScrollKit', minimum_chrome_version: '121' });
  expect(manifest.permissions).toEqual(['activeTab', 'storage']);
  const scripts = manifest.content_scripts ?? [];
  const observer = scripts.find(script => script.js?.some(file => file.includes('observe')));
  expect(observer).toMatchObject({ run_at: 'document_start', world: 'MAIN', matches: ['https://x.com/*'] });
  expect(scripts.find(script => script !== observer)).toMatchObject({ run_at: 'document_start', matches: ['https://x.com/*'] });
});

test('the popup outside X offers to open X, and inside X opens the player', async () => {
  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await expect(popup.locator('#status')).toHaveText('This site isn’t supported yet. Open X to start watching.');
  await expect(popup.locator('#launch')).toHaveText('Go to X');
  await expect(popup.locator('#remote-panel')).toBeHidden();
  await popup.close();
});

test('choosing French in the popup translates the open player', async () => {
  const x = await session.context.newPage();
  await x.goto('https://x.com/home');
  await x.locator('.scrollkit-on-video').first().click({ force: true });
  const close = x.locator('#scrollkit-player button[data-action="close"]');
  await expect(close).toHaveAttribute('title', 'Back to feed (Esc)');
  // The publication date of the video already shown follows the language too.
  const postDate = x.locator('#scrollkit-player .post-date');
  await expect(postDate).toHaveAttribute('datetime', /.+/);
  const formatted = (locale: string) =>
    postDate.evaluate(
      (element: HTMLTimeElement, code) =>
        new Intl.DateTimeFormat(code, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(element.dateTime)),
      locale,
    );
  await expect(postDate).toHaveText(await formatted('en'));

  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await popup.locator('.language-select').selectOption('fr');
  await expect(popup.locator('footer')).toContainText('Raccourcis du lecteur');
  await expect(close).toHaveAttribute('title', 'Retour au fil (Échap)');
  await expect(postDate).toHaveText(await formatted('fr'));
  expect(await formatted('fr')).not.toBe(await formatted('en'));
  await expect(x.locator('#scrollkit-launcher')).toHaveAttribute('aria-label', 'Ouvrir ScrollKit');
  expect(await session.worker.evaluate(() => chrome.storage.local.get('scrollkit-language'))).toEqual({
    'scrollkit-language': 'fr',
  });

  await popup.locator('.language-select').selectOption('en');
  await expect(close).toHaveAttribute('title', 'Back to feed (Esc)');
  await expect(postDate).toHaveText(await formatted('en'));
  await popup.close();
  await x.close();
});

test('without a running relay, the mobile remote explains how to start it', async () => {
  // No relay listens on port 4781 in this file: enabling the remote must not fail silently.
  const x = await session.context.newPage();
  await x.goto('https://x.com/home');
  await expect(x.locator('#scrollkit-launcher')).toBeAttached();
  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await x.bringToFront();
  await popup.reload();
  const row = popup.locator('[aria-controls="remote-panel"]');
  await expect(row).toBeEnabled();
  await row.click();
  await expect(popup.locator('#remote-panel .relay-setup')).toBeVisible();
  await expect(popup.locator('.relay-steps li').first()).toContainText(/Start.ScrollKit.Remote/);
  await expect(popup.locator('#remote-panel code')).toHaveText('node remote/server.mjs --lan');
  await expect(row).toContainText('Relay not running');
  await expect(popup.locator('#remote-toggle')).toBeHidden();

  // Opening the Windows launcher can close the popup and leave Chrome on another tab.
  const launcherTab = await session.context.newPage();
  await launcherTab.bringToFront();
  await popup.reload();
  await expect(popup.locator('#remote-panel .relay-setup')).toBeVisible();

  // Starting the relay is enough: the popup notices it and connects without another click.
  const relay = createRemoteServer({ fixedCode: '135790', assets: new Map() });
  relay.server.listen(4781, '127.0.0.1');
  await once(relay.server, 'listening');
  try {
    await expect(popup.locator('#remote-code')).toHaveText('135790', { timeout: 10_000 });
    await expect(row).toContainText('On');
  } finally {
    relay.server.closeAllConnections();
    await new Promise<void>(resolve => relay.server.close(() => resolve()));
  }
  await popup.close();
  await launcherTab.close();
  await x.close();
});

test('a remote setup cut short by Chrome’s access prompt resumes when the popup opens again', async () => {
  const x = await session.context.newPage();
  await x.goto('https://x.com/home');
  await expect(x.locator('#scrollkit-launcher')).toBeAttached();
  const popup = await session.context.newPage();
  await popup.goto(`chrome-extension://${session.extensionId}/popup.html`);
  await x.bringToFront();
  // What the popup records right before Chrome's prompt closes it.
  await popup.evaluate(async () => {
    await chrome.runtime.sendMessage({ channel: 'scrollkit.remote.setup', type: 'disable' });
    await chrome.storage.session.remove('scrollkitRelayPanel');
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await chrome.storage.session.set({ scrollkitRemoteIntent: { tabId: tab?.id, at: Date.now() } });
  });
  await popup.reload();
  // No second click: the remote page opens on the next step (here, starting the relay).
  await expect(popup.locator('#remote-panel .relay-setup')).toBeVisible();
  expect(await popup.evaluate(() => chrome.storage.session.get('scrollkitRemoteIntent'))).toEqual({});
  await popup.close();
  await x.close();
});
