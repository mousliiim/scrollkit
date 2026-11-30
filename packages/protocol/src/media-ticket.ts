/** Native media retry for TV players with an HTTP stack separate from the paired browser page. ES5 compatible. */
export var MEDIA_TICKET_HEADER = 'X-ScrollKit-Media-Ticket';
export var MEDIA_TICKET_TTL_MS = 10 * 60 * 1000;
export var MEDIA_TRACE_HEADER = 'X-ScrollKit-Media-Trace';

export interface MediaTrace {
  phase: string;
  status: number;
  bytes: number;
  length: number;
  reason: string;
}

export function parseMediaTrace(value: string): MediaTrace | null {
  var match = value.match(/^(waiting|sending|finished|closed),(0|[1-5]\d\d),(\d{1,15}),(-1|\d{1,15}),([a-z-]{0,24})$/);
  return match
    ? {
        phase: match[1] || '',
        status: Number(match[2]),
        bytes: Number(match[3]),
        length: Number(match[4]),
        reason: match[5] || '',
      }
    : null;
}

export function mediaTicket(value: string | null): RegExpMatchArray | null {
  return value && value.length === 59 ? value.match(/^(\d{13})\.([\w-]{12})\.([a-f0-9]{32})$/) : null;
}
