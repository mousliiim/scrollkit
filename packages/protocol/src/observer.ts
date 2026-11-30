/**
 * Messages posted by the MAIN-world network observer to the ISOLATED-world content script.
 * The page can post the same messages, so the content script treats them as untrusted input:
 * clips go through `acceptClips`, operation definitions through the X client allowlist.
 */
import * as z from 'zod/mini';
import { postIdSchema } from './clip';
import { OBSERVER_CHANNEL } from './constants';

const optionalText = (limit: number) => z.catch(z.optional(z.nullable(z.string().check(z.maxLength(limit)))), undefined);

/** A GraphQL response observed in the page, with the clips the observer extracted from it. */
export const timelineMessage = z.object({
  channel: z.literal(OBSERVER_CHANNEL),
  name: z.string().check(z.maxLength(120)),
  id: z.string().check(z.maxLength(120)),
  context: z.string().check(z.maxLength(1000), z.regex(/^(?:\/|search:)/)),
  clips: z.catch(z.array(z.unknown()), []),
  features: optionalText(18000),
  toggles: optionalText(8000),
  variables: optionalText(18000),
  relay: z.catch(z.boolean(), false),
  from: optionalText(3000),
  cursor: optionalText(3000),
});
export type TimelineMessage = z.infer<typeof timelineMessage>;

/** A bookmark mutation the page performed, with X's confirmation. */
export const bookmarkObservation = z.object({
  channel: z.literal(OBSERVER_CHANNEL),
  bookmark: z.object({ id: postIdSchema, enabled: z.boolean(), ok: z.boolean() }),
});
export type BookmarkObservation = z.infer<typeof bookmarkObservation>;
