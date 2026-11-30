/**
 * HTTP for the universal screen runtime: XMLHttpRequest only (every TV and console browser has it), JSON bodies,
 * timeouts, and a round-trip-time estimate fed by every request (used to compensate the one-way delay of snapshots).
 *
 * ES5 style: compiled into screen-boot.js.
 */
import {
  MEDIA_TICKET_HEADER,
  MEDIA_TRACE_HEADER,
  type MediaTrace,
  mediaTicket,
  parseMediaTrace,
} from '@scrollkit/protocol/media-ticket';

export function now(): number {
  return window.performance && typeof window.performance.now === 'function' ? window.performance.now() : new Date().getTime();
}

var rttEstimate = 0;
var rttSamples = 0;

/** Smoothed round-trip time in milliseconds (0 until measured). */
export function rtt(): number {
  return rttEstimate;
}

function sampleRtt(milliseconds: number): void {
  if (!(milliseconds >= 0) || milliseconds > 10000) return;
  rttEstimate = rttSamples ? rttEstimate * 0.8 + milliseconds * 0.2 : milliseconds;
  rttSamples++;
}

/**
 * Offset between the relay's monotonic clock and this page's (relay = local + offset), NTP style: each control
 * request gives a sample `server - (sent + received) / 2`; the sample with the smallest round trip of the recent
 * ones is the least distorted by queuing, so it wins.
 */
var offsets: { offset: number; rtt: number }[] = [];
var clockOffset: number | null = null;

export function sampleClock(serverNow: unknown, sent: number, received: number): void {
  if (typeof serverNow !== 'number' || !isFinite(serverNow) || serverNow <= 0) return;
  var roundTrip = received - sent;
  if (!(roundTrip >= 0) || roundTrip > 5000) return;
  offsets.push({ offset: serverNow - (sent + received) / 2, rtt: roundTrip });
  if (offsets.length > 8) offsets.shift();
  var best = offsets[0];
  for (var index = 1; index < offsets.length; index++) {
    var candidate = offsets[index];
    if (candidate && best && candidate.rtt < best.rtt) best = candidate;
  }
  clockOffset = best ? best.offset : null;
}

/** relay clock − local clock in ms, or null before the first sample. */
export function relayOffset(): number | null {
  return clockOffset;
}

/** Forgets the offset (the relay restarted: its clock started again). */
export function resetClock(): void {
  offsets = [];
  clockOffset = null;
}

export type JSONCallback = (error: Error | null, status: number, data?: unknown, sent?: number, received?: number) => void;

export function requestJSON(method: string, path: string, body: unknown, callback: JSONCallback, timeout?: number): void {
  var xhr = new XMLHttpRequest();
  var started = now();
  var done = false;
  function finish(error: Error | null, status: number, data?: unknown) {
    if (done) return;
    done = true;
    callback(error, status, data, started, now());
  }
  xhr.open(method, path, true);
  xhr.timeout = timeout || 4000;
  if (body !== undefined) xhr.setRequestHeader('Content-Type', 'application/json');
  xhr.onload = function () {
    // Small control responses are a good RTT sample; long ones (probes, streams) are not.
    if ((xhr.responseText || '').length < 20000) sampleRtt(now() - started);
    var data: unknown;
    try {
      data = xhr.responseText ? JSON.parse(xhr.responseText) : undefined;
    } catch (_error) {
      data = undefined;
    }
    if (xhr.status < 200 || xhr.status >= 300) finish(new Error('HTTP ' + xhr.status), xhr.status, data);
    else finish(null, xhr.status, data);
  };
  xhr.onerror = function () {
    finish(new Error('Network error'), 0);
  };
  xhr.ontimeout = function () {
    finish(new Error('Timeout'), 0);
  };
  xhr.send(body === undefined ? null : JSON.stringify(body));
}

/** Checks the paired browser's access and asks for a native playback ticket for the same source. */
export type MediaTraces = [MediaTrace | null, MediaTrace | null];

export function headStatus(path: string, callback: (status: number, ticket: string, traces: MediaTraces | null) => void): void {
  var xhr = new XMLHttpRequest();
  var done = false;
  function finish(status: number, ticket: string, traces: MediaTraces | null) {
    if (done) return;
    done = true;
    callback(status, ticket, traces);
  }
  xhr.open('HEAD', path, true);
  xhr.timeout = 4000;
  xhr.setRequestHeader(MEDIA_TICKET_HEADER, '1');
  xhr.onload = function () {
    var ticket = xhr.getResponseHeader(MEDIA_TICKET_HEADER);
    var trace = xhr.getResponseHeader(MEDIA_TRACE_HEADER);
    var parts = trace && trace.length <= 160 ? trace.split(';') : [];
    finish(
      xhr.status,
      ticket && mediaTicket(ticket) ? ticket : '',
      parts.length === 2 ? [parseMediaTrace(parts[0] || ''), parseMediaTrace(parts[1] || '')] : null,
    );
  };
  xhr.onerror = xhr.ontimeout = function () {
    finish(0, '', null);
  };
  xhr.send(null);
}

/** Measures the relay → screen throughput with a fixed-size download; calls back with bits per second (0 = failed). */
export function probeLink(callback: (bitsPerSecond: number) => void): void {
  var xhr = new XMLHttpRequest();
  var started = now();
  var firstByte = 0;
  xhr.open('GET', '/api/screen/probe', true);
  xhr.timeout = 15000;
  try {
    xhr.responseType = 'arraybuffer';
  } catch (_error) {}
  xhr.onprogress = function () {
    if (!firstByte) firstByte = now();
  };
  xhr.onload = function () {
    var response = xhr.response as ArrayBuffer | string | null;
    var bytes = response ? (typeof response === 'string' ? response.length : response.byteLength) : 0;
    // Exclude the time to first byte (request latency) from the transfer time when the browser reports progress.
    var elapsed = now() - (firstByte && now() - firstByte > 20 ? firstByte : started);
    callback(xhr.status === 200 && bytes > 0 && elapsed > 0 ? Math.round((bytes * 8 * 1000) / elapsed) : 0);
  };
  xhr.onerror = xhr.ontimeout = function () {
    callback(0);
  };
  xhr.send(null);
}

/** Exponential backoff with "equal jitter", same rule as the relay (`backoffDelay` in @scrollkit/core). */
export function backoff(attempt: number, base: number, max: number): number {
  var exponential = Math.min(max, base * 2 ** Math.max(0, Math.min(attempt, 20)));
  return Math.round(exponential / 2 + (Math.random() * exponential) / 2);
}
