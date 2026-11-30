import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { MEDIA_TICKET_TTL_MS, mediaTicket } from '@scrollkit/protocol/media-ticket';

/** A ticket proves pairing for one rendition, peer address and relay origin. The media grant is checked separately. */
export function createMediaTickets(now = Date.now) {
  const key = randomBytes(32);
  const signature = (payload: string, media: string, source: string, audience: string) =>
    createHmac('sha256', key).update(`${payload}\0${media}\0${source}\0${audience}`).digest().subarray(0, 16);

  return {
    issue(receiver: string, media: string, source: string, audience: string): string {
      const payload = `${now() + MEDIA_TICKET_TTL_MS}.${receiver}`;
      return `${payload}.${signature(payload, media, source, audience).toString('hex')}`;
    },
    receiver(ticket: string | null, media: string, source: string, audience: string): string | undefined {
      const [, expires, receiver, mac] = mediaTicket(ticket) ?? [];
      if (!expires || !receiver || !mac || Number(expires) <= now()) return undefined;
      const expected = signature(`${expires}.${receiver}`, media, source, audience);
      return timingSafeEqual(Buffer.from(mac, 'hex'), expected) ? receiver : undefined;
    },
  };
}
