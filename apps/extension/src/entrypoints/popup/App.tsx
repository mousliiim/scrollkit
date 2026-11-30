/**
 * Toolbar popup: a compact launch pad. It shows the platform of the active tab, opens or returns to the
 * player (or the mini player), and manages the local relay used by the phone remote and external screens.
 * Every state shown here comes from the tab's content script or from the relay; nothing is simulated.
 */

import { xAdapter } from '@scrollkit/adapter-x';
import { createPlatformRegistry, type PlatformDescriptor } from '@scrollkit/platform-sdk';
import {
  CHANNELS,
  type PlayerTabState,
  REMOTE_ORIGIN,
  REMOTE_PERMISSION,
  REMOTE_PORT,
  type RemoteSetupResult,
} from '@scrollkit/protocol';
import { BRAND_TAGLINE, brandLogo, type IconName } from '@scrollkit/ui';
import { qrMatrix } from '@scrollkit/ui/qr';
import { LucideIcon, useLanguage } from '@scrollkit/ui/react';
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { browser } from 'wxt/browser';
import { extensionLanguage, saveLanguage } from '../../content/language';

const registry = createPlatformRegistry([xAdapter]);
const LAN_URL = new RegExp(`^http://\\d+\\.\\d+\\.\\d+\\.\\d+:${REMOTE_PORT}/$`);
const HOME_URL = 'https://x.com/home';
/** Starts the relay from the extracted ZIP or a checkout (same command in both). */
const RELAY_COMMAND = 'node remote/server.mjs --lan';
/** While the relay is not running, the popup checks again this often and connects by itself. */
const RELAY_RETRY_MS = 2500;
/** Folder of the remote launcher, as last reported by the relay (chrome.storage.local). */
const RELAY_FOLDER_KEY = 'scrollkitRelayFolder';
const RELAY_PANEL_KEY = 'scrollkitRelayPanel';
/** Same keys as the worker (background/remote-bridge.ts): the setup asked for before Chrome's access prompt. */
const REMOTE_INTENT_KEY = 'scrollkitRemoteIntent';
const REMOTE_RESUMED_KEY = 'scrollkitRemoteResumed';
/** Registered by the Windows launcher and installer: starts the remote launcher (the address carries no data). */
const START_REMOTE_URL = 'scrollkit://start-remote';

type HostSystem = 'windows' | 'mac' | 'other';
type RelayPanel = 'phone' | 'screen';
const hostSystem = (): HostSystem =>
  /Windows/i.test(navigator.userAgent) ? 'windows' : /Mac OS X|Macintosh/i.test(navigator.userAgent) ? 'mac' : 'other';

/** Plain-language steps to start the relay, per system (double-click launchers shipped in the ZIP). */
const RELAY_STEPS: Record<HostSystem, string[]> = {
  windows: [
    'Open “ScrollKit Remote” from the Start menu (after “Install ScrollKit”), or double-click “Start ScrollKit Remote” in the ScrollKit folder.',
    'The first time, it offers to download what it needs (Node.js, free, no administrator rights). Keep its window open.',
    'If Windows asks to allow network access, accept so your phone can connect.',
  ],
  mac: [
    'Open the ScrollKit folder and double-click “Start ScrollKit Remote (Mac, Linux)” (the first time: right-click it, then Open).',
    'The first time, it offers to download what it needs (Node.js, free, no administrator rights). Keep its window open.',
  ],
  other: [
    'In the ScrollKit folder, run “Start ScrollKit Remote (Mac, Linux).command”.',
    'The first time, it offers to download what it needs (Node.js, free, no administrator rights). Keep it running.',
  ],
};

/** What the popup knows about the active tab. */
type TabContext =
  | { kind: 'checking' }
  | { kind: 'unsupported' }
  | { kind: 'reload'; platform: PlatformDescriptor; tabId: number }
  | { kind: 'ready'; platform: PlatformDescriptor; tabId: number; state: PlayerTabState };

const remoteRequest = (type: 'status' | 'enable' | 'disable', tabId?: number): Promise<RemoteSetupResult> =>
  browser.runtime.sendMessage({ channel: CHANNELS.remoteSetup, type, ...(tabId !== undefined && { tabId }) });
/** Approval code of the relay window, or a device action (screen approval, revocation). */
const remoteAction = (message: Record<string, unknown>): Promise<RemoteSetupResult> =>
  browser.runtime.sendMessage({ channel: CHANNELS.remoteSetup, ...message });

const APPROVAL_ERRORS: Record<string, string> = {
  invalid: 'This code is not the one shown by the remote window.',
  'rate-limited': 'Too many attempts. Try again in a minute.',
};

/** Validates the answer of the tab's content script. */
function readTabState(value: unknown): PlayerTabState | null {
  if (!value || typeof value !== 'object' || !('site' in value) || value.site !== true) return null;
  const flag = (key: string) => key in value && Reflect.get(value, key) === true;
  const platform = 'platform' in value && typeof value.platform === 'string' ? value.platform : 'x';
  return {
    site: true,
    platform,
    ...('ready' in value && value.ready === false && { ready: false as const }),
    open: flag('open'),
    floating: flag('floating'),
    post: flag('post'),
    theme: 'theme' in value && value.theme === 'light' ? 'light' : 'dark',
  };
}

function applyTheme(theme: 'light' | 'dark' | undefined): void {
  // Dark by default: light only when the person chose it in the player.
  const effective = theme ?? 'dark';
  document.documentElement.dataset.theme = effective;
}

function Row({
  icon,
  label,
  detail,
  trailing,
  disabled,
  expanded,
  controls,
  onClick,
}: {
  icon: IconName;
  label: string;
  detail?: string;
  trailing?: ReactNode;
  disabled?: boolean;
  expanded?: boolean;
  controls?: string;
  onClick(): void;
}) {
  return (
    <button type="button" className="row" disabled={disabled} aria-expanded={expanded} aria-controls={controls} onClick={onClick}>
      <span className="row-tile">
        <LucideIcon name={icon} className="row-icon" />
      </span>
      <span className="row-text">
        <span className="row-label">{label}</span>
        {detail ? <span className="row-detail">{detail}</span> : null}
      </span>
      {trailing}
      <LucideIcon name="chevron-right" className="row-chevron" />
    </button>
  );
}

/** QR code of the phone remote's local address (no code, no token: the phone still enters the pairing code). */
function RemoteQr({ address, label }: { address: string; label: string }) {
  const { size, path } = qrMatrix(address);
  return (
    <figure className="remote-qr">
      <svg viewBox={`-4 -4 ${size + 8} ${size + 8}`} role="img" aria-label={label} shapeRendering="crispEdges">
        <rect x={-4} y={-4} width={size + 8} height={size + 8} fill="#fff" />
        <path d={path} fill="#000" />
      </svg>
      <figcaption>{label}</figcaption>
    </figure>
  );
}

function CopyButton({ value, label }: { value: string; label: string }) {
  const { t } = useLanguage();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="icon-button"
      aria-label={t(copied ? 'Copied' : label)}
      title={t(copied ? 'Copied' : label)}
      onClick={() =>
        void navigator.clipboard.writeText(value).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          },
          () => setCopied(false),
        )
      }
    >
      <LucideIcon name={copied ? 'check' : 'copy'} />
    </button>
  );
}

export function App() {
  const { language, t } = useLanguage();
  const [ready, setReady] = useState(false);
  const [context, setContext] = useState<TabContext>({ kind: 'checking' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [remote, setRemote] = useState<RemoteSetupResult>({ enabled: false });
  const [remoteReady, setRemoteReady] = useState(false);
  const [remoteBusy, setRemoteBusy] = useState(false);
  const [remotePanel, setRemotePanel] = useState<RelayPanel>('phone');
  /** The popup shows either the launch page or one relay page, so it never needs to scroll. */
  const [detail, setDetail] = useState(false);
  const [launcherRequested, setLauncherRequested] = useState(false);
  const [launcherError, setLauncherError] = useState(false);
  const [approval, setApproval] = useState('');
  const approvalInput = useRef<HTMLInputElement>(null);
  const [screenCode, setScreenCode] = useState('');
  const [screenFeedback, setScreenFeedback] = useState('');
  const needsApproval = Boolean(remote.approval);

  // An approval request needs the user: open its page instead of leaving it behind a row.
  useEffect(() => {
    if (needsApproval) setDetail(true);
  }, [needsApproval]);
  useEffect(() => {
    if (needsApproval && detail) approvalInput.current?.focus();
  }, [needsApproval, detail]);

  async function approveRelay(event: FormEvent) {
    event.preventDefault();
    if (!/^\d{6}$/.test(approval)) return;
    setRemoteBusy(true);
    try {
      const result = await remoteAction({ type: 'approve', code: approval });
      setRemote(result);
      if (!result.approval) setApproval('');
    } catch {
      setRemote(current => ({ ...current, error: 'Couldn’t reach the remote.' }));
    } finally {
      setRemoteBusy(false);
    }
  }

  async function screenAction(message: Record<string, unknown>, done: string) {
    setScreenFeedback('');
    const result = await remoteAction({ type: 'device', ...message }).catch(() => undefined);
    if (result?.approval || result?.offline) {
      setRemote(result);
      return;
    }
    if (!result || result.error || result.offline) {
      setScreenFeedback(result?.error ?? 'Couldn’t reach the remote.');
      return;
    }
    setRemote(result);
    setScreenCode('');
    setScreenFeedback(done);
  }
  const version = browser.runtime.getManifest().version;

  const initialize = useCallback(async () => {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    const tabId = tab?.id;
    if (tabId === undefined) {
      applyTheme(undefined);
      return setContext({ kind: 'unsupported' });
    }
    // The content script only runs on supported sites and names its platform; the URL is a fallback for
    // tabs opened before the extension was installed or updated (they need a reload).
    const state = readTabState(
      await browser.tabs.sendMessage(tabId, { channel: CHANNELS.popup, type: 'state' }).catch(() => null),
    );
    const platform = registry.get(state?.platform ?? '')?.descriptor ?? registry.detect(tab?.url)?.descriptor;
    if (!platform) {
      applyTheme(undefined);
      return setContext({ kind: 'unsupported' });
    }
    if (!state || state.ready === false) {
      applyTheme(undefined);
      return setContext({ kind: 'reload', platform, tabId });
    }
    applyTheme(state.theme);
    setContext({ kind: 'ready', platform, tabId, state });
  }, []);

  useEffect(() => {
    extensionLanguage(locale => {
      document.documentElement.lang = locale;
      setReady(true);
    })
      .then(initialize)
      .catch(() => setContext({ kind: 'unsupported' }));
  }, [initialize]);

  useEffect(() => {
    const previousPanel = browser.storage.session
      .get([RELAY_PANEL_KEY, REMOTE_RESUMED_KEY, REMOTE_INTENT_KEY])
      .catch(() => undefined);
    void Promise.all([previousPanel, remoteRequest('status').catch(() => undefined)]).then(async ([saved, status]) => {
      let result = status;
      const panel = saved?.[RELAY_PANEL_KEY];
      if (panel === 'screen') setRemotePanel('screen');
      // A setup interrupted by Chrome's access prompt: the worker resumed it, or this popup does it now.
      const intent = saved?.[REMOTE_INTENT_KEY];
      const tabId = intent && typeof intent === 'object' ? Reflect.get(intent, 'tabId') : undefined;
      if (!result?.enabled && Number.isInteger(tabId) && (await browser.permissions.contains({ origins: [REMOTE_PERMISSION] }))) {
        void browser.storage.session.remove(REMOTE_INTENT_KEY).catch(() => {});
        result = await remoteRequest('enable', tabId as number).catch(() => result);
        setDetail(true);
      }
      if (saved?.[REMOTE_RESUMED_KEY]) {
        void browser.storage.session.remove(REMOTE_RESUMED_KEY).catch(() => {});
        setDetail(true);
      }
      // A setup the user started (the launcher prompt may have closed the popup) resumes on its page.
      if (result?.offline && (panel === 'phone' || panel === 'screen')) setDetail(true);
      if (result) setRemote(result);
      setRemoteReady(true);
    });
  }, []);

  async function run(task: () => Promise<unknown>) {
    setBusy(true);
    setError('');
    try {
      await task();
      window.close();
    } catch {
      setError('Couldn’t reach this tab. Reload it and try again.');
    } finally {
      setBusy(false);
    }
  }

  const openSite = () => run(() => browser.tabs.create({ url: HOME_URL }));
  const send = (type: 'open' | 'mini') =>
    run(async () => {
      if (context.kind !== 'ready') return;
      const result: unknown = await browser.tabs.sendMessage(context.tabId, { channel: CHANNELS.popup, type });
      if (!(result && typeof result === 'object' && 'opened' in result && result.opened)) throw new Error('Player unavailable');
    });

  async function chooseRemote(panel: RelayPanel) {
    setRemotePanel(panel);
    setDetail(true);
    void browser.storage.session.set({ [RELAY_PANEL_KEY]: panel }).catch(() => {});
    if (remote.enabled || remote.approval || remote.offline || context.kind !== 'ready') return;
    setRemoteBusy(true);
    setRemote({ enabled: false });
    // The first time, Chrome's access prompt closes this popup: leave the request for the worker to finish.
    // Not awaited, so the permission request stays inside the click.
    void browser.storage.session.set({ [REMOTE_INTENT_KEY]: { tabId: context.tabId, at: Date.now() } }).catch(() => {});
    try {
      if (await browser.permissions.request({ origins: [REMOTE_PERMISSION] })) {
        void browser.storage.session.remove(REMOTE_INTENT_KEY).catch(() => {});
        setRemote(await remoteRequest('enable', context.tabId));
      } else {
        setRemote({ enabled: false, error: 'Allow the local connection in Chrome to continue.' });
      }
    } catch {
      setRemote({ enabled: false, error: 'Couldn’t reach the remote.' });
    } finally {
      setRemoteBusy(false);
    }
  }

  async function stopRemote() {
    setRemoteBusy(true);
    try {
      setRemote(await remoteRequest('disable'));
      setApproval('');
      setLauncherRequested(false);
      setLauncherError(false);
      setScreenCode('');
      setScreenFeedback('');
      await browser.storage.session.remove(RELAY_PANEL_KEY).catch(() => {});
      setRemotePanel('phone');
      setDetail(false);
    } catch {
      setRemote(current => ({ ...current, error: 'Couldn’t reach the remote.' }));
    } finally {
      setRemoteBusy(false);
    }
  }

  async function checkRemote() {
    setRemoteBusy(true);
    try {
      setRemote(await remoteRequest('status'));
    } catch {
      setRemote(current => ({ ...current, error: 'Couldn’t reach the remote.' }));
    } finally {
      setRemoteBusy(false);
    }
  }

  // The launcher reports its folder: remember it to point there the next time the relay is not running.
  const [relayFolder, setRelayFolder] = useState('');
  useEffect(() => {
    void browser.storage.local.get(RELAY_FOLDER_KEY).then(saved => {
      const value = saved[RELAY_FOLDER_KEY];
      if (typeof value === 'string') setRelayFolder(value);
    });
  }, []);
  useEffect(() => {
    if (remote.folder && remote.folder !== relayFolder) {
      setRelayFolder(remote.folder);
      void browser.storage.local.set({ [RELAY_FOLDER_KEY]: remote.folder });
    }
  }, [remote.folder, relayFolder]);

  // A requested connection survives the popup closing during Chrome's launcher prompt. The worker remembers the tab.
  useEffect(() => {
    if (remoteBusy || needsApproval || (!remote.offline && remote.lan !== 'checking')) return;
    let disposed = false;
    async function refresh() {
      const result = await remoteRequest('status').catch(() => undefined);
      if (disposed) return;
      if (result) setRemote(result);
      timer = setTimeout(() => void refresh(), RELAY_RETRY_MS);
    }
    let timer = setTimeout(() => void refresh(), RELAY_RETRY_MS);
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [remoteBusy, needsApproval, remote.offline, remote.lan]);

  /** Opens scrollkit://start-remote; Chrome asks before starting the launcher. */
  async function startRemote() {
    setLauncherError(false);
    setLauncherRequested(true);
    try {
      await browser.tabs.create({ url: START_REMOTE_URL, active: true });
    } catch {
      setLauncherError(true);
      setLauncherRequested(false);
    }
  }

  const supported = context.kind === 'ready' || context.kind === 'reload';
  const platformName = supported ? context.platform.name : '';
  const state = context.kind === 'ready' ? context.state : undefined;
  const status =
    context.kind === 'checking'
      ? 'Checking this tab…'
      : context.kind === 'unsupported'
        ? 'This site isn’t supported yet. Open X to start watching.'
        : context.kind === 'reload'
          ? 'Reload this tab to connect ScrollKit.'
          : state?.floating
            ? 'Your mini player is open.'
            : state?.open
              ? 'Your player is open on this tab.'
              : state?.post
                ? 'Open the video from this post.'
                : 'Browse videos from the page you’re on.';
  const primary =
    context.kind === 'unsupported'
      ? { label: 'Go to X', run: openSite }
      : context.kind === 'reload'
        ? {
            label: 'Reload tab',
            run: () => run(() => browser.tabs.reload(context.tabId)),
          }
        : { label: state?.open ? 'Return to player' : 'Open player', run: () => send('open') };

  const urls = (remote.urls ?? []).filter(address => LAN_URL.test(address));
  // Without --lan the relay is only reachable from this computer (another browser window, for example).
  const screenUrls = urls.length ? urls : [`${REMOTE_ORIGIN}/`];
  const remoteOn = remote.enabled && !remote.offline && !needsApproval && !remote.error;
  const relayDown = remote.offline === true;
  const waitingForPlayer = remoteOn && remote.active === false;
  const remoteState = needsApproval ? 'Approval required' : relayDown ? 'Relay not running' : remoteOn ? 'On' : 'Set up';
  const showScreen = detail && remotePanel === 'screen' && remoteOn;
  const showConnection = detail && !showScreen;
  const screens = (remote.devices ?? []).filter(device => device.role === 'screen');
  const onlineScreens = screens.filter(device => device.online).length;
  const phonesLabel = remote.phones
    ? t(remote.phones === 1 ? '1 phone paired' : '{count} phones paired', { count: remote.phones })
    : '';
  const devices = [
    phonesLabel,
    onlineScreens > 1 ? t('{count} screens connected', { count: onlineScreens }) : remote.screen ? t('Screen connected') : '',
  ].filter(Boolean);
  const playerReady = context.kind === 'ready';
  const relayActionsDisabled = !remoteReady || remoteBusy || (!playerReady && !remote.enabled && !relayDown && !needsApproval);
  const relayTone = needsApproval || relayDown ? 'error' : remoteOn ? 'on' : 'off';
  const phoneDetail = remoteBusy ? t('Connecting…') : remoteOn && phonesLabel ? `${t('On')} · ${phonesLabel}` : t(remoteState);
  const screenDetail = t(
    remote.screen ? 'Connected' : needsApproval ? 'Approval required' : relayDown ? 'Relay not running' : 'TV or another browser',
  );
  const windows = hostSystem() === 'windows';

  return (
    <div className="popup" data-view={detail ? 'detail' : 'home'}>
      <header className="header" hidden={detail}>
        <img className="logo" src={brandLogo.dark} data-theme-logo="dark" alt="ScrollKit" width={104} height={31} />
        <img className="logo" src={brandLogo.light} data-theme-logo="light" alt="ScrollKit" width={104} height={31} />
        <p className="tagline">{BRAND_TAGLINE}</p>
      </header>

      <div className="detail-bar" hidden={!detail}>
        <button
          type="button"
          className="icon-button back"
          aria-label={t('Back')}
          title={t('Back')}
          onClick={() => setDetail(false)}
        >
          <LucideIcon name="back" />
        </button>
        <LucideIcon name={remotePanel === 'screen' ? 'cast' : 'phone'} className="detail-icon" />
        <span className="detail-title">{t(remotePanel === 'screen' ? 'External screen' : 'Mobile remote')}</span>
        {/* Approval and relay setup explain themselves below; the badge only reports a working connection. */}
        <span className="detail-state" data-state={relayTone} hidden={!remoteOn && !remoteBusy}>
          <span className="pill" data-state={relayTone} aria-hidden="true" />
          <span className="detail-state-text">
            {remotePanel === 'screen' ? screenDetail : t(remoteBusy ? 'Connecting…' : remoteState)}
          </span>
        </span>
      </div>

      <section className="launch" aria-labelledby="status" hidden={detail}>
        <p className="context" data-supported={supported ? '' : undefined}>
          <span className="context-dot" aria-hidden="true" />
          {supported ? (
            <span>
              {platformName} · {t('Supported site')}
            </span>
          ) : (
            <span>{t(context.kind === 'checking' ? 'Checking…' : 'Unsupported site')}</span>
          )}
        </p>
        <p id="status" className="status" role="status">
          {t(error || status)}
        </p>
        <button
          id="launch"
          type="button"
          className="primary"
          disabled={!ready || context.kind === 'checking' || busy}
          onClick={() => void primary.run()}
        >
          <span>{t(primary.label)}</span>
          <LucideIcon name="arrow-right" />
        </button>
      </section>

      <nav className="actions" aria-label={t('More ways to watch')} hidden={detail}>
        <Row
          icon="float"
          label={t('Mini player')}
          detail={t(state?.floating ? 'Currently open' : 'Floating window over other apps')}
          trailing={<kbd>P</kbd>}
          disabled={!playerReady || busy}
          onClick={() => void send('mini')}
        />
        <Row
          icon="phone"
          label={t('Mobile remote')}
          detail={phoneDetail}
          trailing={<span className="pill" data-state={relayTone} />}
          disabled={relayActionsDisabled}
          expanded={showConnection && remotePanel === 'phone'}
          controls="remote-panel"
          onClick={() => void chooseRemote('phone')}
        />
        <Row
          icon="cast"
          label={t('External screen')}
          detail={screenDetail}
          trailing={remote.screen ? <span className="pill" data-state="on" /> : undefined}
          disabled={relayActionsDisabled}
          expanded={showScreen || (showConnection && remotePanel === 'screen')}
          controls="screen-panel remote-panel"
          onClick={() => void chooseRemote('screen')}
        />
      </nav>

      <section
        id="remote-panel"
        className="panel"
        hidden={!showConnection}
        aria-label={t(remotePanel === 'screen' ? 'External screen' : 'Mobile remote')}
      >
        {relayDown ? (
          <div className="relay-setup">
            <p className="relay-title">
              <LucideIcon name="warning" />
              <span>
                {t(remotePanel === 'screen' ? 'Start ScrollKit Remote to connect a screen' : 'Start the remote on this computer')}
              </span>
            </p>
            {windows ? (
              <>
                <button type="button" id="start-remote" className="primary" onClick={() => void startRemote()}>
                  <span>{t(launcherRequested ? 'Open the launcher again' : 'Start the remote')}</span>
                  <LucideIcon name="arrow-right" />
                </button>
                <p className="panel-help">{t('Chrome asks to open ScrollKit Remote: choose Open.')}</p>
              </>
            ) : null}
            {launcherError ? (
              <p className="panel-help" role="alert">
                {t('Open ScrollKit Remote from the Start menu to continue.')}
              </p>
            ) : null}
            <p className="relay-waiting" role="status">
              <span className="spinner" aria-hidden="true" />
              <span>{t('Waiting for the remote… ScrollKit connects by itself.')}</span>
            </p>
            <details className="disclosure" open={!windows}>
              <summary>
                <span>{t(windows ? 'First time, or nothing happens?' : 'How to start it')}</span>
                <LucideIcon name="chevron-right" className="disclosure-chevron" />
              </summary>
              <div className="disclosure-body">
                <ol className="relay-steps">
                  {RELAY_STEPS[hostSystem()].map(step => (
                    <li key={step}>{t(step)}</li>
                  ))}
                </ol>
                {relayFolder ? (
                  <div className="panel-block">
                    <span className="panel-label">{t('ScrollKit folder')}</span>
                    <div className="command">
                      <code title={relayFolder}>{relayFolder}</code>
                      <CopyButton value={relayFolder} label="Copy folder path" />
                    </div>
                  </div>
                ) : null}
              </div>
            </details>
            {windows ? null : (
              <details className="disclosure">
                <summary>
                  <span>{t('Advanced: start it from a terminal')}</span>
                  <LucideIcon name="chevron-right" className="disclosure-chevron" />
                </summary>
                <div className="disclosure-body">
                  <div className="command">
                    <code>{RELAY_COMMAND}</code>
                    <CopyButton value={RELAY_COMMAND} label="Copy command" />
                  </div>
                </div>
              </details>
            )}
          </div>
        ) : remoteOn ? (
          <>
            <div className="pair-card">
              {remote.lan !== 'checking' && remote.lan !== 'unavailable' && urls.length ? (
                <RemoteQr address={urls[0] ?? ''} label={t('Scan with your phone')} />
              ) : null}
              <div className="pair-info">
                <span className="panel-label">{t('Pairing code')}</span>
                <output id="remote-code" className="code" aria-label={t('Pairing code')}>
                  {remote.code ?? '······'}
                </output>
                <span className="panel-help">
                  {t(urls.length ? 'Scan the QR code, then enter this code.' : 'Enter this code on your phone.')}
                </span>
              </div>
            </div>
            {remote.lan === 'checking' ? (
              <p className="relay-waiting" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>{t('Checking the local network…')}</span>
              </p>
            ) : remote.lan === 'unavailable' ? (
              <div className="lan-error" role="alert">
                <p className="relay-title">
                  <LucideIcon name="warning" />
                  <span>{t('Your phone can’t reach this computer yet')}</span>
                </p>
                {remote.lanError ? <p className="panel-help">{remote.lanError}</p> : null}
                <p className="panel-help">
                  {t(
                    'Check that the phone is on the same Wi-Fi. On Windows, accept the network prompt, then close the remote window and start it again.',
                  )}
                </p>
              </div>
            ) : urls.length ? (
              <div className="panel-block">
                <span className="panel-label">{t('Or open on your phone')}</span>
                <ul id="remote-urls" className="links">
                  {urls.map(address => (
                    <li key={address}>
                      <a href={address} target="_blank" rel="noopener">
                        {address.replace(/^http:\/\//, '').replace(/\/$/, '')}
                      </a>
                      <CopyButton value={address} label="Copy link" />
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="panel-help">
                {t('Only this computer can connect: start the remote with “Start ScrollKit Remote” to use a phone.')}
              </p>
            )}
            <p className="devices" role="status" data-connected={devices.length ? '' : undefined}>
              <span className="pill" data-state={devices.length ? 'on' : 'off'} aria-hidden="true" />
              <span>{devices.length ? devices.join(' · ') : t('No device connected yet.')}</span>
            </p>
            {waitingForPlayer ? <p className="panel-help">{t('Open the ScrollKit player on your computer.')}</p> : null}
          </>
        ) : !needsApproval && remoteBusy ? (
          <p className="relay-waiting" role="status">
            <span className="spinner" aria-hidden="true" />
            {t('Connecting…')}
          </p>
        ) : null}
        {remote.error ? (
          <p className="panel-help" role="alert">
            {t(remote.error)}
          </p>
        ) : null}
        {remote.approval ? (
          <form id="relay-approval" className="approval" onSubmit={event => void approveRelay(event)}>
            <p className="relay-title">
              <LucideIcon name="warning" />
              <span>{t('Authorize this browser')}</span>
            </p>
            <p className="panel-help">
              {t('Type the approval code shown in the ScrollKit Remote window to allow this browser.')}
            </p>
            <div className="command code-field">
              <input
                id="approval-code"
                ref={approvalInput}
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                aria-label={t('Approval code')}
                placeholder="000000"
                value={approval}
                onChange={event => setApproval(event.target.value.replace(/\D/g, '').slice(0, 6))}
              />
              <button type="submit" className="secondary accent" disabled={remoteBusy || approval.length !== 6}>
                {t('Allow')}
              </button>
            </div>
            {APPROVAL_ERRORS[remote.approval] ? (
              <p className="panel-help error" role="alert">
                {t(APPROVAL_ERRORS[remote.approval] ?? '')}
              </p>
            ) : null}
            <p className="panel-help subtle">{t('After approval, you can pair your phone or screen.')}</p>
          </form>
        ) : null}
        {relayDown || needsApproval || (remote.error && remote.enabled) ? (
          <div className="button-row">
            <button type="button" className="secondary" disabled={remoteBusy} onClick={() => void checkRemote()}>
              <LucideIcon name="refresh" />
              <span>{t('Retry')}</span>
            </button>
            {relayDown || needsApproval ? (
              <button type="button" className="secondary danger" disabled={remoteBusy} onClick={() => void stopRemote()}>
                {t('Cancel')}
              </button>
            ) : null}
          </div>
        ) : null}
        <button
          id="remote-toggle"
          type="button"
          className="secondary danger"
          hidden={!remoteOn}
          disabled={remoteBusy}
          onClick={() => void stopRemote()}
        >
          <LucideIcon name="power" />
          <span>{t('Turn off the mobile remote')}</span>
        </button>
      </section>

      <section id="screen-panel" className="panel" hidden={!showScreen} aria-label={t('External screen')}>
        {waitingForPlayer ? <p className="panel-help">{t('Open the ScrollKit player on your computer.')}</p> : null}
        <ol className="steps">
          <li>
            <span className="step-text">
              {t(urls.length || remote.lan === 'checking' ? 'On the TV or the other computer, open:' : 'On this computer, open:')}
            </span>
            {remote.lan === 'checking' && !urls.length ? (
              <p className="relay-waiting" role="status">
                <span className="spinner" aria-hidden="true" />
                <span>{t('Checking the local network…')}</span>
              </p>
            ) : (
              <ul className="links">
                {screenUrls.map(address => (
                  <li key={address}>
                    <a href={`${address}screen`} target="_blank" rel="noopener">
                      {`${address.replace(/^http:\/\//, '')}screen`}
                    </a>
                    <CopyButton value={`${address}screen`} label="Copy link" />
                  </li>
                ))}
              </ul>
            )}
            {!urls.length && remote.lan !== 'checking' ? (
              <p className="panel-help subtle">{t('Start ScrollKit Remote with local network access to connect a TV.')}</p>
            ) : null}
          </li>
          <li>
            <span className="step-text">{t('Enter the six-digit code shown on the screen.')}</span>
            <form
              className="command code-field"
              onSubmit={event => {
                event.preventDefault();
                if (screenCode.length === 6) void screenAction({ action: 'approve', code: screenCode }, 'Screen paired.');
              }}
            >
              <input
                id="popup-screen-code"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                aria-label={t('Code shown on the screen')}
                placeholder="000000"
                value={screenCode}
                onChange={event => setScreenCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
              />
              <button type="submit" className="secondary accent" disabled={screenCode.length !== 6}>
                {t('Pair screen')}
              </button>
            </form>
          </li>
        </ol>
        <p className="panel-help feedback" role="status">
          {t(screenFeedback)}
        </p>
        {screens.length ? (
          <button
            type="button"
            className="secondary danger"
            onClick={() => void screenAction({ action: 'revoke-all' }, 'Sharing stopped.')}
          >
            <LucideIcon name="power" />
            <span>{t('Disconnect all screens ({count})', { count: screens.length })}</span>
          </button>
        ) : null}
      </section>

      <footer className="footer">
        <span className="shortcut">
          <kbd>?</kbd>
          <span>{t('Player shortcuts')}</span>
        </span>
        <select
          className="language-select"
          aria-label={t('Language')}
          value={language}
          onChange={event => void saveLanguage(event.target.value)}
        >
          <option value="en">English</option>
          <option value="fr">Français</option>
        </select>
        <span className="version">v{version}</span>
      </footer>
    </div>
  );
}
