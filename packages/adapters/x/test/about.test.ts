import assert from 'node:assert/strict';
import { onTestFinished, test, vi } from 'vitest';
import { fake } from '../../../../tests/support/fake';
import { createAboutSource, parseAbout, regionCode } from '../src/about';
import { createXClient, rateWindow, XRequestError } from '../src/client';
import { identity } from '../src/model';
import { watchesTimeline } from '../src/operations';

const aboutPayload = (basedIn: string, accurate = true) => ({
  data: {
    user_result_by_screen_name: {
      result: {
        __typename: 'User',
        core: { created_at: 'Thu Oct 01 10:00:00 +0000 2020', screen_name: 'alice' },
        about_profile: {
          account_based_in: basedIn,
          location_accurate: accurate,
          source: 'West Asia App Store',
          username_changes: { count: '2' },
        },
      },
    },
  },
});

test('reads where X places an account and maps countries to region codes', () => {
  assert.deepEqual(parseAbout(aboutPayload('France')), {
    basedIn: 'France',
    region: 'FR',
    accurate: true,
    source: 'West Asia App Store',
    joined: 'Thu Oct 01 10:00:00 +0000 2020',
    usernameChanges: 2,
  });
  const region = parseAbout(aboutPayload('North America', false));
  assert.equal(region?.region, undefined);
  assert.equal(region?.accurate, false);
  assert.equal(parseAbout({ data: { timeline: {} } }), undefined);
  assert.equal(parseAbout('not json'), undefined);
  assert.equal(regionCode('United States'), 'US');
  assert.equal(regionCode('united kingdom'), 'GB');
  assert.equal(regionCode('Türkiye'), 'TR');
  assert.equal(regionCode('Germany'), 'DE');
  assert.equal(regionCode('Serbia'), 'RS');
  assert.equal(regionCode('Europe'), undefined);
  assert.equal(regionCode(''), undefined);
});

test('the about query is allowlisted but never read as a video timeline', () => {
  assert.equal(watchesTimeline('AboutAccountQuery'), false);
  assert.equal(watchesTimeline('TweetDetail'), true);
});

test('looks accounts up once, one at a time, urgent ones first', async () => {
  const asked: string[] = [];
  let clock = 0;
  const source = createAboutSource(
    {
      read: async (_name, variables) => {
        asked.push(String(variables.screenName));
        return aboutPayload(variables.screenName === 'bob' ? 'Japan' : 'France');
      },
    },
    {
      interval: 100,
      now: () => clock,
      wait: async milliseconds => {
        clock += milliseconds;
      },
    },
  );
  const first = source.load('alice');
  const second = source.load('carol');
  const urgent = source.load('bob', { urgent: true });
  const again = source.load('Alice');
  assert.equal(again, first);
  assert.equal((await urgent)?.region, 'JP');
  await Promise.all([first, second]);
  // `bob` arrived before X was asked anything: it jumps ahead of the others.
  assert.deepEqual(asked, ['bob', 'alice', 'carol']);
  assert.equal(source.peek('ALICE')?.basedIn, 'France');
  assert.equal(await source.load('alice'), source.peek('alice'));
  assert.equal(asked.length, 3);
  assert.ok(clock >= 200, 'requests are paced');
  assert.equal(await source.load('not a handle'), null);
});

/** A fake clock: waiting moves time forward at once. */
function clock() {
  const state = { time: 0 };
  return {
    state,
    now: () => state.time,
    wait: async (milliseconds: number) => {
      state.time += milliseconds;
    },
  };
}

test('a rate limit makes lookups wait for X, then they resume on their own', async () => {
  const time = clock();
  let calls = 0;
  const source = createAboutSource(
    {
      read: async () => {
        calls++;
        if (calls === 1) throw new XRequestError('limited', 'Slow down', 5000);
        return aboutPayload('Japan');
      },
    },
    { interval: 0, now: time.now, wait: time.wait },
  );
  const [first, second] = await Promise.all([source.load('alice'), source.load('bob')]);
  assert.equal(first?.region, 'JP', 'the limited lookup is asked again once X allows it');
  assert.equal(second?.region, 'JP');
  assert.ok(time.state.time >= 5000, 'nothing is asked before X resets its window');
  assert.equal(calls, 3);

  // Without a reset time, lookups back off (1, 2 then 4 minutes) and give up after three attempts.
  const refused = clock();
  const always = createAboutSource(
    {
      read: async () => {
        throw new XRequestError('limited', 'Slow down');
      },
    },
    { interval: 0, now: refused.now, wait: refused.wait },
  );
  assert.equal(await always.load('alice'), null);
  assert.equal(always.peek('alice'), undefined, 'a failed lookup is not cached');
  assert.equal(refused.state.time, 3 * 60_000);
});

test("replies keep to a budget and leave X's last requests to profile cards", async () => {
  const time = clock();
  const asked: string[] = [];
  const read = async (_name: string, variables: Record<string, unknown>) => {
    asked.push(`${variables.screenName}@${time.state.time}`);
    return aboutPayload('Spain');
  };
  const budgeted = createAboutSource({ read }, { interval: 0, budget: 2, now: time.now, wait: time.wait });
  await Promise.all([budgeted.load('a1'), budgeted.load('a2'), budgeted.load('a3'), budgeted.load('b1', { urgent: true })]);
  // Urgent lookups ignore the budget; the third reply waits for the budget window to roll over.
  assert.deepEqual(asked, ['b1@0', 'a1@0', 'a2@0', 'a3@900000']);

  const window = { remaining: 4, resetAt: 60_000 };
  const later = clock();
  const reserved: string[] = [];
  const kept = createAboutSource(
    {
      read: async (_name, variables) => {
        reserved.push(`${variables.screenName}@${later.state.time}`);
        window.remaining = Math.max(0, window.remaining - 1);
        if (later.state.time >= window.resetAt) window.remaining = 100;
        return aboutPayload('Spain');
      },
      rate: () => window,
    },
    { interval: 0, reserve: 4, now: later.now, wait: later.wait },
  );
  await Promise.all([kept.load('reply'), kept.load('card', { urgent: true })]);
  // X has 4 requests left: the card uses one, the reply waits for X's window to reset.
  assert.deepEqual(reserved, ['card@0', 'reply@60000']);
});

test('a full queue drops the oldest replies', async () => {
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const busy = createAboutSource(
    {
      read: async () => {
        await gate;
        return aboutPayload('Spain');
      },
    },
    { interval: 0, queue: 2, wait: async () => {} },
  );
  const running = busy.load('first');
  await Promise.resolve();
  await Promise.resolve();
  const dropped = busy.load('second');
  const kept = [busy.load('third'), busy.load('fourth')];
  assert.equal(await dropped, null);
  release();
  assert.equal((await running)?.region, 'ES');
  assert.deepEqual(
    (await Promise.all(kept)).map(about => about?.basedIn),
    ['Spain', 'Spain'],
  );
});

test('answers are saved for two weeks, "none" for a day, and read back on the next page', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const day = 86_400_000;
  const time = clock();
  time.state.time = 30 * day;
  let saved: Record<string, unknown> = {
    carol: { about: { basedIn: 'Japan', accurate: true, source: '', joined: '' }, at: 20 * day },
    old: { about: { basedIn: 'Peru', source: '', joined: '' }, at: 10 * day },
    nobody: { about: null, at: 30 * day - 1000 },
    stale: { about: null, at: 28 * day },
    'not a handle': { about: { basedIn: 'Chile' }, at: 30 * day },
    broken: 'nope',
  };
  const asked: string[] = [];
  const store = {
    read: async () => saved,
    write: (entries: Record<string, unknown>) => {
      saved = entries;
    },
  };
  const read = async (_name: string, variables: Record<string, unknown>) => {
    asked.push(String(variables.screenName));
    return aboutPayload('France');
  };
  const source = createAboutSource({ read }, { interval: 0, store, now: time.now, wait: time.wait });
  assert.equal((await source.load('Carol'))?.region, 'JP');
  assert.equal(await source.load('nobody'), null);
  assert.equal((await source.load('old'))?.region, 'FR', 'older than two weeks: asked again');
  assert.equal((await source.load('stale'))?.region, 'FR', '"none" is asked again after a day');
  assert.deepEqual(asked, ['old', 'stale']);
  vi.advanceTimersByTime(2000);
  assert.deepEqual(Object.keys(saved).sort(), ['carol', 'nobody', 'old', 'stale']);
  const next = createAboutSource({ read }, { interval: 0, store, now: time.now, wait: time.wait });
  assert.equal((await next.load('old'))?.region, 'FR');
  assert.equal(asked.length, 2, 'the next page reads the saved answer');
});

test('profiles carry their counts, join date, location, verification and banner', () => {
  const profile = identity({
    core: {
      user_results: {
        result: {
          rest_id: '42',
          is_blue_verified: true,
          core: { screen_name: 'alice', name: 'Alice', created_at: 'Thu Oct 01 10:00:00 +0000 2020' },
          location: { location: ' Lyon ' },
          legacy: {
            followers_count: 1200,
            friends_count: 80,
            description: 'Bio',
            profile_banner_url: 'https://pbs.twimg.com/profile_banners/42/1700000000',
          },
        },
      },
    },
  });
  assert.equal(profile.following, 80);
  assert.equal(profile.followers, 1200);
  assert.equal(profile.joined, 'Thu Oct 01 10:00:00 +0000 2020');
  assert.equal(profile.location, 'Lyon');
  assert.equal(profile.verified, true);
  assert.equal(profile.banner, 'https://pbs.twimg.com/profile_banners/42/1700000000/600x200');
  const untrusted = identity({
    core: { user_results: { result: { legacy: { profile_banner_url: 'https://example.test/profile_banners/42/1' } } } },
  });
  assert.equal(untrusted.banner, '');
  assert.equal(untrusted.verified, false);
});

test('asks X the way its own client does: Relay query on api.x.com, the id seen in the page first', async () => {
  const entry = 'https://abs.twimg.com/x-web/x-web/entry-client-test.js';
  const previous = globalThis.document;
  const scripts = [{ src: entry }] as unknown as Document['scripts'];
  globalThis.document = fake<Document>({ cookie: 'ct0=fixture', scripts });
  onTestFinished(() => {
    if (previous === undefined) delete globalThis.document;
    else globalThis.document = previous;
  });
  const reads: URL[] = [];
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input: RequestInfo | URL) => {
    if (input === entry) return new Response('const auth = `Bearer fixture-token`;');
    reads.push(input as URL);
    return Response.json(aboutPayload('Japan'));
  });
  const client = createXClient();
  // The query lives in a bundle X loads on demand: its known Relay id is used.
  assert.equal(parseAbout(await client.read('AboutAccountQuery', { screenName: 'alice' }))?.region, 'JP');
  const [first] = reads;
  assert.equal(first?.origin + first?.pathname, 'https://api.x.com/graphql/R6gGgMGsdart9aosWYQybw/AboutAccountQuery');
  assert.deepEqual(JSON.parse(first?.searchParams.get('variables') ?? ''), {
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
    screenName: 'alice',
  });
  // Once the page itself asks, its id and provider flags win (never its other variables).
  client.remember({
    name: 'AboutAccountQuery',
    id: 'fresh',
    relay: true,
    variables: JSON.stringify({ screenName: 'someone', __relay_internal__pv__other: false }),
  });
  await client.read('AboutAccountQuery', { screenName: 'bob' });
  assert.equal(reads[1]?.pathname, '/graphql/fresh/AboutAccountQuery');
  assert.deepEqual(JSON.parse(reads[1]?.searchParams.get('variables') ?? ''), {
    __relay_internal__pv__xclientsfeaturesappviewerisloggedinrelayprovider: true,
    __relay_internal__pv__other: false,
    screenName: 'bob',
  });
});

test("reads X's rate window from its headers", () => {
  const headers = (values: Record<string, string>) => new Headers(values);
  assert.deepEqual(rateWindow(headers({ 'x-rate-limit-remaining': '3', 'x-rate-limit-reset': '100' }), 50_000), {
    remaining: 3,
    resetAt: 100_000,
  });
  assert.equal(rateWindow(headers({ 'x-rate-limit-remaining': '3', 'x-rate-limit-reset': '10' }), 50_000), undefined);
  assert.equal(rateWindow(headers({ 'x-rate-limit-reset': '100' }), 0), undefined);
  assert.equal(rateWindow(headers({ 'x-rate-limit-remaining': '-1', 'x-rate-limit-reset': '100' }), 0), undefined);
  assert.equal(rateWindow(headers({ 'x-rate-limit-remaining': '1', 'x-rate-limit-reset': '9e12' }), 0)?.resetAt, 86_400_000);
});
