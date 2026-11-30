/** Browser window fullscreen ("presentation") requested by the phone remote for the player tab. */
import type { WindowMessage, WindowResult } from '@scrollkit/protocol';
import { browser } from 'wxt/browser';

export async function presentWindow(
  message: WindowMessage,
  tabId: number,
  windowId: number,
  allowed: () => Promise<boolean>,
): Promise<WindowResult> {
  const current = await browser.windows.get(windowId);
  if (message.type === 'state') return { active: current.state === 'fullscreen' };
  if (message.type === 'leave') {
    if (current.state === 'fullscreen') await browser.windows.update(windowId, { state: message.restore ?? 'normal' });
    return { active: false };
  }
  // Only the tab the user connected to the phone remote may take over the window.
  if (!(await allowed())) return {};
  await browser.tabs.update(tabId, { active: true });
  const updated = await browser.windows.update(windowId, { state: 'fullscreen', focused: true });
  return { active: updated.state === 'fullscreen', restore: current.state };
}
