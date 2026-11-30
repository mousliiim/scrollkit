/**
 * Universal screen runtime (ES5): runs on every receiver, from old TV and console browsers to current desktop
 * browsers. It pairs the screen, negotiates capabilities with the relay, receives snapshots (Server-Sent Events
 * with polling as a fallback, or polling alone), plays the planned sources through the shared playback controller,
 * reports what really happens, and shows a local diagnostics panel.
 *
 * The ES module (`main.ts`) only adds what modern browsers can do better (MediaCapabilities); there is a single
 * playback and synchronization engine.
 *
 * Keep ES5-compatible syntax here and in ./runtime: `var`, functions, no classes, no destructuring, no for…of;
 * esbuild fails the build otherwise. Avoid post-ES5 library calls (`includes`, `find`, `Object.assign`…).
 */
import type { MediaTrace } from '@scrollkit/protocol/media-ticket';
import type { ScreenEnhancements } from './bridge';
import { detectCapabilities, type RuntimeCapabilities } from './runtime/capabilities';
import { backoff, now, probeLink, requestJSON, resetClock, rtt, sampleClock } from './runtime/http';
import { currentLanguage, detectLanguage, localize, setLanguage, t } from './runtime/messages';
import { createOverlays, type OverlayMedia, write } from './runtime/overlays';
import { createPlayer, type PlayerMedia, type PlayerPlayback, type PlayerSource } from './runtime/player';

interface Snapshot {
  phase?: string;
  code?: string;
  v?: number;
  now?: number;
  device?: { id?: string; name?: string };
  audioWanted?: boolean;
  playback?: {
    paused?: boolean;
    muted?: boolean;
    rate?: number;
    volume?: number;
    age?: number;
    epoch?: number;
    seq?: number;
    audio?: string;
    media?:
      | (OverlayMedia & { id?: string; sources?: unknown[]; unavailable?: boolean; unsupported?: boolean; reason?: string })
      | null;
  };
}

var MEDIA_PATH = /^\/api\/media\/[\w-]{8,48}\/[\w-]{1,48}$/;
var OPAQUE = /^[\w-]{1,48}$/;
var POLL_CONNECTED_MS = 1000;
var POLL_WITH_STREAM_MS = 5000;
var STREAM_STALE_MS = 9500;
var REPORT_MS = 5000;
var PROBE_EVERY_MS = 180000;
/** Without mouse, touch or remote activity for this long, the on-screen buttons fade out. */
var IDLE_MS = 4000;

(function (window: Window, document: Document) {
  function element<T extends HTMLElement = HTMLElement>(id: string): T {
    var found = document.getElementById(id);
    if (!found) throw new Error('Missing #' + id);
    return found as T;
  }
  var lobby = element('lobby');
  var viewer = element('viewer');
  var code = element('screen-code');
  var lobbyStatus = element('lobby-status');
  var retryButton = element<HTMLButtonElement>('new-code');
  var video = element<HTMLVideoElement>('display-video');
  var wait = element('wait');
  var audioButton = element<HTMLButtonElement>('screen-audio');
  var audioLabel = element('screen-audio-label');
  var fullscreenButton = element<HTMLButtonElement>('fullscreen');
  var doctor = element('doctor');
  var doctorList = element('doctor-list');
  var doctorButton = element<HTMLButtonElement>('doctor-toggle');
  var doctorClose = element<HTMLButtonElement>('doctor-close');
  var overlays = createOverlays();
  var nativeVideoFit = 'objectFit' in video.style || 'webkitObjectFit' in video.style;

  var capabilities: RuntimeCapabilities = detectCapabilities(video);
  var phase = '';
  var deviceId = '';
  var helloSent = '';
  var lastEpoch = -1;
  var lastSeq = -1;
  var fresh = true;
  var lastSnapshot: Snapshot | null = null;
  var stream: EventSource | undefined;
  var streamSeen = 0;
  var streamAttempts = 0;
  var streamRetryAt = 0;
  var lastPoll = 0;
  var polling = false;
  var requesting = false;
  var failures = 0;
  var lastReport = 0;
  var reportPending = false;
  var linkBitsPerSecond = 0;
  var lastProbe = 0;
  var reportedAudible = false;
  var audioRoute = 'desktop';
  var message = '';
  var lastAutoCode = -1e9;

  var player = createPlayer(
    video,
    {
      report: function (event) {
        sendReport(event.event, event.error);
      },
      changed: render,
    },
    {
      noRateControl: function () {
        return capabilities.playbackRate === 'unsupported';
      },
    },
  );

  // ------------------------------------------------------------------ language

  function applyLanguage(value: string): void {
    setLanguage(value);
    var selects = document.getElementsByTagName('select');
    for (var index = 0; index < selects.length; index++) {
      var select = selects[index];
      if (select && select.className.indexOf('language-select') >= 0) select.value = currentLanguage();
    }
    document.title = t('ScrollKit · Écran');
    localize(document.body);
    render();
  }

  // ------------------------------------------------------------------ rendering

  function showMessage(text: string): void {
    message = text;
    wait.hidden = !text;
    write(wait, text ? t(text) : '');
  }

  function fitLegacyVideo(): void {
    if (nativeVideoFit || !video.videoWidth || !video.videoHeight || !viewer.clientWidth || !viewer.clientHeight) return;
    var widthScale = viewer.clientWidth / video.videoWidth;
    var heightScale = viewer.clientHeight / video.videoHeight;
    var scale = video.getAttribute('data-fit') === 'fill' ? Math.max(widthScale, heightScale) : Math.min(widthScale, heightScale);
    var width = Math.round(video.videoWidth * scale);
    var height = Math.round(video.videoHeight * scale);
    video.style.width = width + 'px';
    video.style.height = height + 'px';
    video.style.left = Math.round((viewer.clientWidth - width) / 2) + 'px';
    video.style.top = Math.round((viewer.clientHeight - height) / 2) + 'px';
  }

  function render(): void {
    var metrics = player.metrics();
    var state = metrics.state;
    var playback = lastSnapshot && lastSnapshot.playback;
    var media = playback && playback.media;
    if (phase !== 'connected') return;
    if (!playback) showMessage('En attente d’une vidéo sur ScrollKit…');
    else if (state === 'disconnected') showMessage('Reconnexion à ScrollKit…');
    else if (media && media.unavailable) showMessage('Cette vidéo est disponible sur l’ordinateur.');
    else if (state === 'unsupported')
      showMessage(
        (media && (media.reason === 'codec-unsupported' || media.reason === 'delivery-unsupported')) ||
          metrics.lastError === 'decode' ||
          metrics.lastError === 'unsupported'
          ? 'Ce format vidéo n’est pas pris en charge par cet écran.'
          : 'Cet écran ne peut pas lire cette vidéo.',
      );
    else if (state === 'error' && metrics.lastError === 'network')
      showMessage('La vidéo n’arrive pas jusqu’à cet écran. Vérifie le Wi-Fi de la TV et de l’ordinateur. Nouvel essai…');
    else if (state === 'error' && metrics.lastError === 'unauthorized')
      showMessage('Cet écran n’est plus autorisé. Associe-le à nouveau.');
    else if (state === 'blocked') showMessage('Appuie sur OK pour activer le son.');
    else if (state === 'switching' || state === 'recovering') showMessage('Optimisation de la lecture…');
    else if (state === 'loading' || state === 'buffering') showMessage('La vidéo se charge…');
    else if (!media) showMessage('En attente d’une vidéo sur ScrollKit…');
    else showMessage('');
    var wanted = player.audioWanted();
    var label = metrics.playBlocked
      ? 'Lancer la vidéo'
      : metrics.audioBlocked
        ? 'Activer le son'
        : wanted && audioRoute !== 'other'
          ? 'Couper le son ici'
          : 'Activer le son';
    write(audioLabel, t(label));
    audioButton.setAttribute('aria-pressed', String(wanted && !metrics.audioBlocked));
    audioButton.title = t(
      audioRoute === 'here' ? 'Son sur cet écran' : audioRoute === 'other' ? 'Son sur un autre écran' : 'Son sur l’ordinateur',
    );
    showOverlay();
    if (!doctor.hidden) renderDoctor();
  }

  // The caption follows the clip on screen, which can still be the previous one (auto-next in free mode).
  var overlayMedia: { [id: string]: OverlayMedia } = {};
  var overlayIds: string[] = [];
  var overlayShown: OverlayMedia | null | undefined;
  function rememberOverlay(id: string, media: OverlayMedia): void {
    if (!overlayMedia[id]) {
      overlayIds.push(id);
      if (overlayIds.length > 3) delete overlayMedia[overlayIds.shift() || ''];
    }
    overlayMedia[id] = media;
  }
  function showOverlay(): void {
    var id = player.showing();
    var media = id ? overlayMedia[id] || null : null;
    if (media === overlayShown) return;
    overlayShown = media;
    overlays.show(media);
  }

  function renderDoctor(): void {
    var metrics = player.metrics();
    var media = lastSnapshot && lastSnapshot.playback && lastSnapshot.playback.media;
    var unavailable = t('indisponible');
    var formats = Object.keys(capabilities.media).map(function (key) {
      return key + ' ' + capabilities.media[key];
    });
    var rows: [string, string][] = [
      ['Runtime', capabilities.runtime + ' · v' + capabilities.protocol],
      ['Transport', stream ? 'SSE' : 'polling'],
      ['State', metrics.state],
      ['Source', metrics.label || unavailable],
      [t('Sélection de la source'), media && typeof media.reason === 'string' ? media.reason.slice(0, 40) : unavailable],
      [t('Dernier essai vidéo'), metrics.lastAttempt || '—'],
      [t('Requête directe au relais'), metrics.mediaTraces ? formatMediaTrace(metrics.mediaTraces[0]) : '—'],
      [t('Requête avec ticket'), metrics.mediaTraces ? formatMediaTrace(metrics.mediaTraces[1]) : '—'],
      ['Video', metrics.videoWidth ? metrics.videoWidth + '×' + metrics.videoHeight : unavailable],
      ['Startup', metrics.startupMs === null ? unavailable : metrics.startupMs + ' ms'],
      [
        t('Accès média'),
        metrics.access === 'ticket' ? t('ticket (le lecteur natif n’envoie pas le cookie)') : metrics.access || '—',
      ],
      [
        'Buffering',
        metrics.bufferingMs + ' ms · ' + metrics.stalls + ' stalls · ' + metrics.seekStalls + ' ' + t('après un saut'),
      ],
      [t('Synchro'), t(metrics.sync === 'follow' ? 'suit l’ordinateur (son sur l’ordinateur)' : 'libre (son ici ou coupé)')],
      ['Drift', metrics.driftMs === null ? unavailable : metrics.driftMs + ' ms'],
      ['Hard seeks', String(metrics.hardSeeks) + (metrics.seekCostMs ? ' · ' + metrics.seekCostMs + ' ms' : '')],
      [t('Changements de vitesse'), String(metrics.rateChanges)],
      ['RTT', rtt() ? Math.round(rtt()) + ' ms' : unavailable],
      ['Link', linkBitsPerSecond ? Math.round(linkBitsPerSecond / 100000) / 10 + ' Mbit/s' : unavailable],
      ['Frames', metrics.decodedFrames === null ? unavailable : metrics.droppedFrames + ' dropped / ' + metrics.decodedFrames],
      ['Audio', audioRoute + (metrics.audible ? ' · audible' : '')],
      ['Display', capabilities.display.width + '×' + capabilities.display.height + ' @' + capabilities.display.pixelRatio + 'x'],
      ['Rate control', capabilities.playbackRate],
      ['Formats', formats.join(', ')],
      ['Last error', metrics.lastError || '—'],
    ];
    var html = '';
    for (var index = 0; index < rows.length; index++) {
      var row = rows[index];
      if (!row) continue;
      html += '<dt></dt><dd></dd>';
    }
    if (doctorList.childNodes.length !== rows.length * 2) doctorList.innerHTML = html;
    for (var position = 0; position < rows.length; position++) {
      var entry = rows[position];
      var term = doctorList.childNodes[position * 2] as HTMLElement | undefined;
      var detail = doctorList.childNodes[position * 2 + 1] as HTMLElement | undefined;
      if (entry && term && detail) {
        write(term, entry[0]);
        write(detail, entry[1]);
      }
    }
  }

  function formatMediaTrace(trace: MediaTrace | null): string {
    if (!trace) return t('Aucune requête récente reçue');
    var detail: string[] = [];
    if (trace.status) detail.push('HTTP ' + trace.status);
    if (trace.length >= 0) detail.push(trace.bytes + ' / ' + trace.length + ' ' + t('octets envoyés'));
    if (trace.reason === 'cookie-missing') detail.push(t('Cookie absent'));
    else if (trace.reason === 'cookie-refused') detail.push(t('Cookie refusé'));
    else if (trace.reason === 'ticket-refused') detail.push(t('Ticket refusé'));
    else if (trace.reason === 'relay-timeout') detail.push(t('Délai du relais dépassé'));
    else if (trace.reason) detail.push(trace.reason);
    if (trace.phase === 'closed') detail.push(t('Connexion fermée avant la fin'));
    else if (trace.phase === 'waiting') detail.push(t('En attente des en-têtes'));
    else if (trace.phase === 'sending') detail.push(t('Transfert en cours'));
    return detail.join(' · ');
  }

  // ------------------------------------------------------------------ snapshots

  function sources(value: unknown[] | undefined): PlayerSource[] {
    var list: PlayerSource[] = [];
    if (!value || !value.length) return list;
    for (var index = 0; index < value.length && index < 16; index++) {
      var item = value[index] as {
        id?: unknown;
        path?: unknown;
        label?: unknown;
        container?: unknown;
        videoCodec?: unknown;
        width?: unknown;
        height?: unknown;
      } | null;
      if (!item || typeof item.id !== 'string' || !OPAQUE.test(item.id)) continue;
      if (typeof item.path !== 'string' || !MEDIA_PATH.test(item.path)) continue;
      var container = typeof item.container === 'string' && /^(mp4|webm|mpegts)$/.test(item.container) ? item.container : '';
      var codec = typeof item.videoCodec === 'string' && /^(avc|hevc|av1|vp8|vp9)$/.test(item.videoCodec) ? item.videoCodec : '';
      var format = container + (codec ? '/' + codec : '');
      if (
        typeof item.width === 'number' &&
        typeof item.height === 'number' &&
        item.width > 0 &&
        item.height > 0 &&
        item.width < 10000 &&
        item.height < 10000
      ) {
        format += ' ' + Math.round(item.width) + '×' + Math.round(item.height);
      }
      list.push({
        id: item.id,
        path: item.path,
        label: typeof item.label === 'string' ? item.label.slice(0, 16) : '',
        format: format,
      });
    }
    return list;
  }

  function playerPlayback(snapshot: Snapshot): PlayerPlayback | null {
    var playback = snapshot.playback;
    if (!playback) return null;
    var media = playback.media;
    var playerMedia: PlayerMedia | null = null;
    if (media && !media.unavailable && !media.unsupported && typeof media.id === 'string' && OPAQUE.test(media.id)) {
      var list = sources(media.sources);
      if (list.length) {
        var number = function (value: unknown) {
          return typeof value === 'number' && isFinite(value) ? Math.max(0, value) : 0;
        };
        playerMedia = {
          id: media.id,
          key: typeof media.key === 'string' ? media.key : '',
          jump: number(media.jump),
          time: number(media.time),
          duration: number(media.duration),
          stalled: media.stalled === true,
          loop: media.loop !== false,
          fit: media.fit === 'fill' ? 'fill' : 'contain',
          sources: list,
        };
      }
    }
    return {
      sentAt: typeof snapshot.now === 'number' && isFinite(snapshot.now) ? snapshot.now : 0,
      paused: playback.paused !== false,
      muted: playback.muted === true,
      rate: typeof playback.rate === 'number' && isFinite(playback.rate) ? Math.max(0.25, Math.min(2, playback.rate)) : 1,
      volume: typeof playback.volume === 'number' && isFinite(playback.volume) ? Math.max(0, Math.min(1, playback.volume)) : 1,
      age: typeof playback.age === 'number' && isFinite(playback.age) ? Math.max(0, playback.age) : 0,
      audio: typeof playback.audio === 'string' ? playback.audio : 'desktop',
      media: playerMedia,
      unavailable: Boolean(media && media.unavailable),
      unsupported: Boolean(media && media.unsupported) || Boolean(media && !media.unavailable && !playerMedia),
    };
  }

  /** Applies a snapshot unless it is older than one already applied (out of order, duplicate). */
  function accept(snapshot: Snapshot | null | undefined, at: number): void {
    if (!snapshot || typeof snapshot !== 'object') return;
    if (snapshot.phase === 'pending') {
      if (typeof snapshot.code === 'string' && /^\d{6}$/.test(snapshot.code)) showLobby(snapshot.code, '');
      return;
    }
    if (snapshot.phase !== 'connected') {
      showLobby('', 'Le code a expiré ou la diffusion a été arrêtée.');
      // A TV should not need a button press: ask for a fresh code (at most every 10 s).
      if (now() - lastAutoCode > 10000) {
        lastAutoCode = now();
        requestCode();
      }
      return;
    }
    var playback = snapshot.playback;
    var id = snapshot.device && typeof snapshot.device.id === 'string' ? snapshot.device.id : '';
    if (id !== deviceId) {
      deviceId = id;
      fresh = true;
    }
    // A relay clock that went backwards means the relay restarted: its clock offset must be measured again.
    if (
      typeof snapshot.now === 'number' &&
      lastSnapshot &&
      typeof lastSnapshot.now === 'number' &&
      snapshot.now + 1000 < lastSnapshot.now
    ) {
      resetClock();
    }
    if (playback && typeof playback.epoch === 'number' && typeof playback.seq === 'number') {
      var newer = playback.epoch > lastEpoch || (playback.epoch === lastEpoch && playback.seq > lastSeq);
      if (!newer && !fresh) return;
      lastEpoch = playback.epoch;
      lastSeq = playback.seq;
      fresh = false;
    }
    lastSnapshot = snapshot;
    if (phase !== 'connected') {
      phase = 'connected';
      lobby.hidden = true;
      viewer.hidden = false;
      failures = 0;
    }
    if (helloSent !== deviceId) hello();
    if (snapshot.audioWanted !== player.audioWanted()) player.setAudioWanted(snapshot.audioWanted === true, false);
    audioRoute = playback && typeof playback.audio === 'string' ? playback.audio : 'desktop';
    var value = playerPlayback(snapshot);
    var previousFit = video.getAttribute('data-fit');
    if (value) player.update(value, at);
    else player.stop();
    if (previousFit !== video.getAttribute('data-fit')) fitLegacyVideo();
    var media = playback && playback.media;
    if (value && value.media && media) rememberOverlay(value.media.id, media);
    showOverlay();
    openStream();
    render();
  }

  function showLobby(pendingCode: string, status: string): void {
    var wasConnected = phase === 'connected';
    phase = pendingCode ? 'pending' : 'expired';
    lobby.hidden = false;
    viewer.hidden = true;
    write(code, pendingCode);
    write(lobbyStatus, status ? t(status) : '');
    retryButton.hidden = Boolean(pendingCode);
    if (wasConnected) {
      player.stop();
      showOverlay();
      closeStream();
      lastSnapshot = null;
      deviceId = helloSent = '';
      fresh = true;
    }
  }

  // ------------------------------------------------------------------ transport

  function hello(): void {
    var target = deviceId;
    helloSent = target;
    requestJSON('POST', '/api/screen/hello', { capabilities: capabilities }, function (error, _status, data, sent, received) {
      if (!error && data && sent !== undefined && received !== undefined) sampleClock((data as Snapshot).now, sent, received);
      if (error) helloSent = '';
      else accept(data as Snapshot, now());
    });
  }

  function requestCode(): void {
    if (requesting) return;
    requesting = true;
    retryButton.disabled = true;
    requestJSON('POST', '/api/screen/request', {}, function (error, _status, data) {
      requesting = false;
      retryButton.disabled = false;
      if (error) {
        write(lobbyStatus, t('Impossible de contacter ScrollKit.'));
        retryButton.hidden = false;
        return;
      }
      accept(data as Snapshot, now());
    });
  }

  function closeStream(): void {
    if (!stream) return;
    stream.close();
    stream = undefined;
  }

  function openStream(): void {
    var Source = (window as { EventSource?: typeof EventSource }).EventSource;
    if (stream || !Source || phase !== 'connected' || now() < streamRetryAt) return;
    var next = new Source('/api/screen/events');
    stream = next;
    streamSeen = now();
    next.onopen = function () {
      streamAttempts = 0;
      fresh = true;
    };
    next.onmessage = function (event: MessageEvent<string>) {
      if (stream !== next) return;
      streamSeen = now();
      var snapshot: Snapshot | null = null;
      try {
        snapshot = JSON.parse(event.data);
      } catch (_error) {
        return;
      }
      accept(snapshot, now());
    };
    next.onerror = function () {
      if (stream !== next) return;
      closeStream();
      // Exponential backoff with jitter; polling keeps the screen updated meanwhile.
      streamRetryAt = now() + backoff(streamAttempts++, 1000, 30000);
      poll(true);
    };
  }

  function poll(force?: boolean): void {
    var time = now();
    // While a code is shown, poll often: the screen starts playing as soon as a phone approves it.
    var interval = phase === 'pending' ? 400 : phase !== 'connected' ? 2000 : stream ? POLL_WITH_STREAM_MS : POLL_CONNECTED_MS;
    if (polling || requesting || (!force && time - lastPoll < interval)) return;
    polling = true;
    lastPoll = time;
    requestJSON('GET', '/api/screen/status', undefined, function (error, _status, data, sent, received) {
      polling = false;
      if (!error && data && sent !== undefined && received !== undefined) sampleClock((data as Snapshot).now, sent, received);
      if (error) {
        failures++;
        if (phase === 'connected') render();
        else write(lobbyStatus, t('Impossible de contacter ScrollKit.'));
        return;
      }
      if (failures) fresh = true;
      failures = 0;
      var snapshot = data as Snapshot | undefined;
      // An unknown screen (first visit, expired, relay restarted without remembering it) gets a new code.
      accept(snapshot, now());
    });
  }

  function sendReport(event: string, error: string): void {
    if (phase !== 'connected') return;
    if (reportPending && event === 'none') return;
    var metrics = player.metrics();
    reportPending = true;
    lastReport = now();
    reportedAudible = metrics.audible;
    requestJSON(
      'POST',
      '/api/screen/report',
      {
        state: metrics.state,
        media: metrics.media,
        source: metrics.source,
        event: event,
        error: error,
        startupMs: metrics.startupMs,
        bufferingMs: metrics.bufferingMs,
        playingMs: metrics.playingMs,
        stalls: metrics.stalls,
        hardSeeks: metrics.hardSeeks,
        droppedFrames: metrics.droppedFrames,
        decodedFrames: metrics.decodedFrames,
        driftMs: metrics.driftMs,
        rttMs: rtt() ? Math.round(rtt()) : null,
        audible: metrics.audible,
        videoWidth: metrics.videoWidth,
        videoHeight: metrics.videoHeight,
        linkBitsPerSecond: linkBitsPerSecond,
      },
      function () {
        reportPending = false;
      },
    );
  }

  function probe(): void {
    if (phase !== 'connected' || now() - lastProbe < PROBE_EVERY_MS) return;
    lastProbe = now();
    probeLink(function (bitsPerSecond) {
      if (bitsPerSecond) linkBitsPerSecond = bitsPerSecond;
    });
  }

  // ------------------------------------------------------------------ controls

  if (!nativeVideoFit) {
    video.addEventListener('loadedmetadata', fitLegacyVideo);
    video.addEventListener('resize', fitLegacyVideo);
    window.addEventListener('resize', fitLegacyVideo);
  }
  audioButton.addEventListener('click', function () {
    var metrics = player.metrics();
    var wanted = metrics.playBlocked || metrics.audioBlocked ? true : !player.audioWanted();
    // Inside the click: the only moment many TV browsers accept to play with sound.
    player.setAudioWanted(wanted, true);
    requestJSON('POST', '/api/screen/audio', { enabled: wanted }, function () {});
    window.setTimeout(function () {
      sendReport('none', '');
    }, 300);
  });
  var enterFullscreen = viewer.requestFullscreen || (viewer as { webkitRequestFullscreen?: () => void }).webkitRequestFullscreen;
  fullscreenButton.hidden = !enterFullscreen;
  fullscreenButton.addEventListener('click', function () {
    var doc = document as Document & { webkitExitFullscreen?: () => void; webkitFullscreenElement?: Element | null };
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      var exit = doc.exitFullscreen || doc.webkitExitFullscreen;
      if (exit) {
        var exiting = exit.call(doc) as unknown as { catch?: (handler: () => void) => void } | undefined;
        if (exiting && exiting.catch) exiting.catch(function () {});
      }
    } else if (enterFullscreen) {
      var entering = enterFullscreen.call(viewer) as unknown as { catch?: (handler: () => void) => void } | undefined;
      if (entering && entering.catch) entering.catch(function () {});
    }
  });
  function toggleDoctor(): void {
    doctor.hidden = !doctor.hidden;
    if (!doctor.hidden) {
      renderDoctor();
      doctorClose.focus();
    } else doctorButton.focus();
  }
  // Buttons fade out after a few seconds without activity; the first key press only brings them back, so a
  // remote never presses an invisible button.
  var idleTimer = 0;
  function canHide(): boolean {
    var metrics = player.metrics();
    return doctor.hidden && phase === 'connected' && !metrics.playBlocked && !metrics.audioBlocked;
  }
  function scheduleIdle(): void {
    window.clearTimeout(idleTimer);
    idleTimer = window.setTimeout(function () {
      if (canHide()) viewer.setAttribute('data-idle', '');
      else scheduleIdle();
    }, IDLE_MS);
  }
  function wake(): boolean {
    var wasIdle = viewer.hasAttribute('data-idle');
    viewer.removeAttribute('data-idle');
    scheduleIdle();
    return wasIdle;
  }
  document.addEventListener('mousemove', wake);
  document.addEventListener('touchstart', wake);
  document.addEventListener('pointerdown', wake);
  document.addEventListener(
    'keydown',
    function (event: KeyboardEvent) {
      if (wake() && (event.key === 'Enter' || event.key === ' ' || event.keyCode === 13)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );
  scheduleIdle();
  doctorButton.addEventListener('click', toggleDoctor);
  doctorClose.addEventListener('click', toggleDoctor);
  document.addEventListener('keydown', function (event: KeyboardEvent) {
    // "i" or the remote's Info key toggles the diagnostics; OK on a focused button already clicks it.
    if (event.key === 'i' || event.key === 'Info' || event.keyCode === 457) toggleDoctor();
  });
  retryButton.addEventListener('click', requestCode);
  var selects = document.getElementsByTagName('select');
  for (var index = 0; index < selects.length; index++) {
    var select = selects[index];
    if (!select || select.className.indexOf('language-select') < 0) continue;
    select.addEventListener('change', function (this: HTMLSelectElement) {
      applyLanguage(this.value);
    });
  }

  window.addEventListener('pagehide', function () {
    closeStream();
    if (phase === 'connected' && reportedAudible && navigator.sendBeacon) {
      try {
        navigator.sendBeacon('/api/screen/audio', new Blob(['{"enabled":false}'], { type: 'application/json' }));
      } catch (_error) {}
    }
  });

  // ------------------------------------------------------------------ enhancements from the ES module

  var enhancements: ScreenEnhancements = {
    capabilities: function () {
      return capabilities;
    },
    refine: function (patch) {
      if (patch.runtime) capabilities.runtime = patch.runtime;
      if (patch.autoplay) capabilities.autoplay = patch.autoplay;
      if (patch.media) {
        var keys = Object.keys(patch.media);
        for (var index = 0; index < keys.length; index++) {
          var key = keys[index];
          if (key) capabilities.media[key] = patch.media[key] || 'unknown';
        }
      }
      // Send the refined profile: the relay re-plans with it.
      if (phase === 'connected') hello();
    },
  };
  window.scrollkitScreen = enhancements;

  applyLanguage(detectLanguage());
  showMessage(message);
  requestCode();
  window.setInterval(function () {
    var time = now();
    if (stream && time - streamSeen > STREAM_STALE_MS) {
      // The relay sends a heartbeat every 4 s: silence means the stream is dead even if the socket looks open.
      closeStream();
      streamRetryAt = time + backoff(streamAttempts++, 1000, 30000);
    }
    if (phase === 'connected') {
      player.tick();
      if (time - lastReport > REPORT_MS || player.metrics().audible !== reportedAudible) sendReport('none', '');
      probe();
    }
    poll(false);
  }, 250);
})(window, document);
