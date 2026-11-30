/**
 * Typed contracts of the messages exchanged between extension contexts (chrome.runtime / chrome.tabs).
 * Every receiver parses incoming messages with these schemas before acting on them.
 */
import * as z from 'zod/mini';
import { postIdSchema } from './clip';
import { CHANNELS } from './constants';
import type { DeviceSummary } from './relay';

const cursor = z.optional(z.string().check(z.minLength(1), z.maxLength(3000)));

// popup → content script
export const popupMessage = z.object({
  channel: z.literal(CHANNELS.popup),
  type: z.enum(['state', 'open', 'mini']),
});
export type PopupMessage = z.infer<typeof popupMessage>;

export interface PlayerTabState {
  site: true;
  /** Platform id of the tab (`x`), from the adapter that runs there. */
  platform?: string;
  ready?: false;
  open?: boolean;
  floating?: boolean;
  theme?: 'light' | 'dark';
  post?: boolean;
}

// service worker → content script
export const remoteStartMessage = z.object({ channel: z.literal(CHANNELS.remote), type: z.literal('start') });
export type RemoteStartMessage = z.infer<typeof remoteStartMessage>;

// popup → service worker
export const remoteSetupMessage = z.discriminatedUnion('type', [
  z.object({ channel: z.literal(CHANNELS.remoteSetup), type: z.literal('status') }),
  z.object({ channel: z.literal(CHANNELS.remoteSetup), type: z.literal('disable') }),
  z.object({
    channel: z.literal(CHANNELS.remoteSetup),
    type: z.literal('enable'),
    tabId: z.int().check(z.minimum(0)),
  }),
  /** The approval code printed by the relay, to bind this browser to a relay that already knows another one. */
  z.object({ channel: z.literal(CHANNELS.remoteSetup), type: z.literal('approve'), code: z.string().check(z.regex(/^\d{6}$/)) }),
  /** Device management from the popup. */
  z.object({
    channel: z.literal(CHANNELS.remoteSetup),
    type: z.literal('device'),
    action: z.enum(['approve', 'rename', 'revoke', 'revoke-all', 'remember', 'quality', 'audio']),
    id: z.optional(z.string().check(z.regex(/^[\w-]{8,32}$/))),
    code: z.optional(z.string().check(z.regex(/^\d{6}$/))),
    name: z.optional(z.string().check(z.maxLength(40))),
    mode: z.optional(z.enum(['auto', 'original', 'data-saver', 'quality', 'compatibility'])),
    remember: z.optional(z.boolean()),
  }),
  z.object({ channel: z.literal(CHANNELS.remoteSetup), type: z.literal('diagnostics') }),
]);
export type RemoteSetupMessage = z.infer<typeof remoteSetupMessage>;

export interface RemoteSetupResult {
  enabled: boolean;
  offline?: boolean;
  code?: string;
  urls?: string[];
  active?: boolean;
  phones?: number;
  screen?: boolean;
  lan?: 'off' | 'checking' | 'ready' | 'unavailable';
  lanError?: string;
  launcher?: boolean;
  folder?: string;
  devices?: DeviceSummary[];
  /** The relay knows another browser: the person must type the code the relay window shows. */
  approval?: 'required' | 'invalid' | 'rate-limited';
  /** Result of a device action or a diagnostics request. */
  error?: string;
  diagnostics?: unknown;
}

// content script → service worker
export const remotePollMessage = z.object({
  channel: z.literal(CHANNELS.remotePoll),
  type: z.enum(['poll', 'wake', 'stop']),
  state: z.optional(z.unknown()),
});
export type RemotePollMessage = z.infer<typeof remotePollMessage>;

export const WINDOW_STATES = ['normal', 'maximized', 'fullscreen'] as const;
export const windowMessage = z.discriminatedUnion('type', [
  z.object({ channel: z.literal(CHANNELS.window), type: z.literal('state') }),
  z.object({ channel: z.literal(CHANNELS.window), type: z.literal('enter') }),
  z.object({
    channel: z.literal(CHANNELS.window),
    type: z.literal('leave'),
    restore: z.catch(z.optional(z.enum(WINDOW_STATES)), undefined),
  }),
]);
export type WindowMessage = z.infer<typeof windowMessage>;
export type WindowState = (typeof WINDOW_STATES)[number];

export interface WindowResult {
  active?: boolean;
  restore?: string;
  failed?: boolean;
}

// content script ↔ service worker (port named CHANNELS.search)
export const searchPortMessage = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({ type: z.literal('page'), topic: z.unknown(), cursor: z.catch(cursor, undefined) }),
]);
export type SearchPortMessage = z.infer<typeof searchPortMessage>;

// search helper tab → service worker: one page of native search results
export const searchResultsMessage = z.object({
  channel: z.literal(CHANNELS.search),
  clips: z.array(z.unknown()),
  cursor: z.catch(cursor, undefined),
  from: z.catch(cursor, undefined),
});
export type SearchResultsMessage = z.infer<typeof searchResultsMessage>;

// service worker → search helper tab
export const searchNextMessage = z.object({ channel: z.literal(CHANNELS.search), type: z.literal('next') });

// content script ↔ service worker (bookmark helper tab)
export const bookmarkMessage = z.discriminatedUnion('type', [
  z.object({
    channel: z.literal(CHANNELS.bookmark),
    type: z.literal('open'),
    postId: postIdSchema,
    enabled: z.optional(z.boolean()),
  }),
  z.object({ channel: z.literal(CHANNELS.bookmark), type: z.literal('ready') }),
  z.object({ channel: z.literal(CHANNELS.bookmark), type: z.literal('result'), result: z.unknown() }),
]);
export type BookmarkMessage = z.infer<typeof bookmarkMessage>;

export interface BookmarkJob {
  postId: string;
  enabled: boolean | undefined;
}

export type BookmarkResult = { enabled: boolean } | { failed: true } | null;

/** Parses a value with a schema and returns the data, or undefined when the value does not match. */
export function parseMessage<T>(schema: z.ZodMiniType<T>, value: unknown): T | undefined {
  const result = schema.safeParse(value);
  return result.success ? result.data : undefined;
}
