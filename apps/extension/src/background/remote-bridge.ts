/**
 * Bridge to the local relay. Only the service worker talks to `http://127.0.0.1:4781`, after the user
 * granted the optional host permission from the popup. The tab that enabled the remote is kept in
 * session storage so a restarted service worker keeps serving it.
 *
 * The relay only obeys a desktop that presents its key (`X-ScrollKit-Desktop-Key`). The first browser that asks a
 * relay gets a key; another browser needs the approval code the relay prints in its window. The key is stored in
 * `chrome.storage.local` (`scrollkitRelayKey`) and is never sent anywhere but to the loopback relay.
 */
import {
  CHANNELS,
  DESKTOP_HEADER,
  desktopInfo,
  desktopPoll,
  REMOTE_ORIGIN,
  REMOTE_PERMISSION,
  type RemotePollMessage,
  type RemoteSetupMessage,
  type RemoteSetupResult,
  relayError,
  remoteStatus,
} from '@scrollkit/protocol';
import { browser } from 'wxt/browser';

const STORAGE_KEY = 'scrollkitRemoteTab';
const PENDING_TAB_KEY = 'scrollkitRemotePendingTab';
const KEY_STORAGE = 'scrollkitRelayKey';
const KEY_HEADER = 'X-ScrollKit-Desktop-Key';
const HEADERS = { 'Content-Type': 'application/json', [DESKTOP_HEADER]: '1' };
const REQUEST_TIMEOUT_MS = 6000;
const KEY = /^[A-Za-z0-9_-]{43}$/;

class ApprovalNeeded extends Error {
  readonly reason: 'required' | 'invalid' | 'rate-limited';

  constructor(reason: 'required' | 'invalid' | 'rate-limited') {
    super('The relay needs an approval code.');
    this.reason = reason;
  }
}

class RelayRefused extends Error {}

async function sessionTab(key: string): Promise<number | undefined> {
  const value = (await browser.storage.session.get(key))[key];
  return typeof value === 'number' && Number.isInteger(value) ? value : undefined;
}

export const remoteTab = () => sessionTab(STORAGE_KEY);
const setupTab = async () => (await sessionTab(PENDING_TAB_KEY)) ?? (await remoteTab());

export const hasRemotePermission = () => browser.permissions.contains({ origins: [REMOTE_PERMISSION] });

async function storedKey(): Promise<string | undefined> {
  const value = (await browser.storage.local.get(KEY_STORAGE))[KEY_STORAGE];
  return typeof value === 'string' && KEY.test(value) ? value : undefined;
}

async function request(action: string, body: unknown, key?: string): Promise<Response> {
  return fetch(`${REMOTE_ORIGIN}/api/desktop/${action}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: key ? { ...HEADERS, [KEY_HEADER]: key } : HEADERS,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    cache: 'no-store',
    redirect: 'error',
  });
}

/** Asks the relay for a key (without a code the first time; with the code the relay printed afterwards). */
async function claim(approval?: string): Promise<string> {
  const response = await request('claim', approval ? { approval } : {});
  const result: unknown = await response.json().catch(() => null);
  const data = result && typeof result === 'object' ? (result as Record<string, unknown>) : {};
  if (response.ok && typeof data.key === 'string' && KEY.test(data.key)) {
    currentKey = data.key;
    await browser.storage.local.set({ [KEY_STORAGE]: data.key });
    return data.key;
  }
  if (response.status === 429) throw new ApprovalNeeded('rate-limited');
  if (response.status === 409) throw new ApprovalNeeded(data.approval === 'approval-invalid' ? 'invalid' : 'required');
  throw new Error('Remote server unavailable');
}

let automaticClaim: Promise<string> | undefined;
/**
 * The key this worker obtained, as soon as the relay issued it. Storage is written right after, so a request that
 * read storage just before would otherwise claim again, and the relay (already bound) would ask for an approval
 * code although this browser had just been accepted.
 */
let currentKey: string | undefined;
browser.storage.onChanged.addListener((changes, area) => {
  const change = changes[KEY_STORAGE];
  if (area !== 'local' || !change) return;
  currentKey = typeof change.newValue === 'string' && KEY.test(change.newValue) ? change.newValue : undefined;
});

async function acquireKey(rejected?: string): Promise<string> {
  const key = currentKey ?? (await storedKey());
  if (key && key !== rejected) return key;
  // Checked again after the storage read: another request may have obtained the key meanwhile.
  if (currentKey && currentKey !== rejected) return currentKey;
  // Popup status and player polling can both notice a new relay. Share the first claim.
  automaticClaim ??= claim().finally(() => {
    automaticClaim = undefined;
  });
  return automaticClaim;
}

async function desktop(action: string, body?: unknown): Promise<unknown> {
  let key = await acquireKey();
  let response = await request(action, body, key);
  if (response.status === 401) {
    // The relay does not know this key (new relay state, or it was reset): ask again.
    key = await acquireKey(key);
    response = await request(action, body, key);
  }
  if (!response.ok) {
    const result: unknown = await response.json().catch(() => null);
    if (response.status >= 400 && response.status < 500 && response.status !== 401) {
      throw new RelayRefused(relayError(result, 'Relais indisponible'));
    }
    throw new Error('Remote server unavailable');
  }
  return response.json();
}

function approvalResult(error: unknown, enabled: boolean): RemoteSetupResult {
  if (error instanceof ApprovalNeeded) return { enabled, approval: error.reason };
  if (error instanceof RelayRefused) return { enabled, error: error.message };
  return { enabled, offline: true };
}

async function connectionInfo(tab: number): Promise<RemoteSetupResult> {
  const info = desktopInfo(await desktop('info'));
  if ((await setupTab()) !== tab) return { enabled: false };
  const pending = await sessionTab(PENDING_TAB_KEY);
  if (pending === tab) {
    await browser.storage.session.set({ [STORAGE_KEY]: tab });
    await browser.storage.session.remove(PENDING_TAB_KEY);
  }
  await browser.tabs.sendMessage(tab, { channel: CHANNELS.remote, type: 'start' }).catch(() => {});
  return { enabled: true, ...info };
}

let setupQueue: Promise<unknown> = Promise.resolve();

export function setupRemote(message: RemoteSetupMessage): Promise<RemoteSetupResult> {
  const result = setupQueue.then(() => handleSetup(message));
  setupQueue = result.catch(() => {});
  return result;
}

async function handleSetup(message: RemoteSetupMessage): Promise<RemoteSetupResult> {
  if (message.type === 'disable') {
    await browser.storage.session.remove([STORAGE_KEY, PENDING_TAB_KEY]);
    const key = await storedKey();
    if (key && (await hasRemotePermission())) await request('disconnect', {}, key).catch(() => {});
    return { enabled: false };
  }
  if (message.type === 'approve') {
    const tab = await setupTab();
    if (tab === undefined || !(await hasRemotePermission())) return { enabled: false };
    try {
      await claim(message.code);
      return await connectionInfo(tab);
    } catch (error) {
      return approvalResult(error, (await remoteTab()) !== undefined);
    }
  }
  if (message.type === 'device' || message.type === 'diagnostics') {
    const enabled = (await remoteTab()) !== undefined;
    if (!(await hasRemotePermission())) return { enabled };
    try {
      if (message.type === 'diagnostics') return { enabled, diagnostics: await desktop('diagnostics') };
      const { action, id, code, name, mode, remember } = message;
      await desktop(action === 'approve' ? 'screens/approve' : `devices/${action}`, { id, code, name, mode, remember });
      return { enabled, ...desktopInfo(await desktop('info')) };
    } catch (error) {
      return approvalResult(error, enabled);
    }
  }
  if (message.type === 'enable') {
    if (!(await hasRemotePermission())) return { enabled: false };
    await browser.storage.session.set({ [PENDING_TAB_KEY]: message.tabId });
    try {
      return await connectionInfo(message.tabId);
    } catch (error) {
      return approvalResult(error, false);
    }
  }
  const tab = await setupTab();
  if (tab !== undefined && (await hasRemotePermission())) {
    if (!(await browser.tabs.get(tab).catch(() => null))) {
      if ((await sessionTab(PENDING_TAB_KEY)) === tab) await browser.storage.session.remove(PENDING_TAB_KEY);
      if ((await remoteTab()) === tab) await browser.storage.session.remove(STORAGE_KEY);
      return { enabled: false };
    }
    try {
      return await connectionInfo(tab);
    } catch (error) {
      return approvalResult(error, (await remoteTab()) !== undefined);
    }
  }
  return { enabled: false };
}

/**
 * The popup records what the person asked for right before Chrome's permission prompt, because that prompt
 * closes the popup: once access is granted, the worker carries on by itself.
 */
export const REMOTE_INTENT_KEY = 'scrollkitRemoteIntent';
/** Set when the worker resumed a setup: the next popup opens straight on the relay page. */
export const REMOTE_RESUMED_KEY = 'scrollkitRemoteResumed';
const INTENT_FOR_MS = 2 * 60 * 1000;

export async function resumeRemoteSetup(): Promise<void> {
  const intent: unknown = (await browser.storage.session.get(REMOTE_INTENT_KEY))[REMOTE_INTENT_KEY];
  await browser.storage.session.remove(REMOTE_INTENT_KEY);
  const tabId = intent && typeof intent === 'object' ? Reflect.get(intent, 'tabId') : undefined;
  const at = intent && typeof intent === 'object' ? Reflect.get(intent, 'at') : undefined;
  if (!Number.isInteger(tabId) || typeof at !== 'number' || Date.now() - at > INTENT_FOR_MS) return;
  if (!(await browser.tabs.get(tabId as number).catch(() => null))) return;
  await setupRemote({ channel: CHANNELS.remoteSetup, type: 'enable', tabId: tabId as number });
  await browser.storage.session.set({ [REMOTE_RESUMED_KEY]: true });
  // Show the next step without a second click when Chrome allows it (Chrome 127+); otherwise the popup
  // opens on it the next time.
  await browser.action.openPopup?.().catch(() => {});
}

/** Long poll on behalf of the player tab that enabled the remote. */
export async function pollRemote(message: RemotePollMessage, tabId: number) {
  if (tabId !== (await remoteTab()) || !(await hasRemotePermission())) return { disabled: true };
  try {
    const result = desktopPoll(await desktop(message.type, { state: remoteStatus(message.state) }));
    return { screenConnected: result.screenConnected, screenAudio: result.screenAudio, commands: result.commands };
  } catch {
    return { offline: true };
  }
}
