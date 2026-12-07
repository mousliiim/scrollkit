import assert from 'node:assert/strict';
import { setLanguage } from '@scrollkit/i18n';
import { afterEach, test } from 'vitest';
import { CARD_MARK_CASES } from '../../../tests/support/rich-text-cases';
import { relativeTime, richText } from '../src/player-view/markup';

const NOW = Date.UTC(2026, 11, 5, 12, 0, 0);
const ago = (seconds: number) => new Date(NOW - seconds * 1000);
/** Intl separates numbers and units with non-breaking spaces. */
const read = (seconds: number) => relativeTime(ago(seconds), NOW).replace(/\s/gu, ' ');

afterEach(() => setLanguage('en'));

test('reply times read as "just now", minutes, hours and days, then a short date after a week', () => {
  setLanguage('en');
  assert.equal(read(20), 'Just now');
  assert.equal(read(47 * 60), '47 min. ago');
  assert.equal(read(3 * 3600 + 120), '3 hr. ago');
  assert.equal(read(2 * 86_400), '2 days ago');
  assert.equal(read(8 * 86_400), 'Nov 27');
});

test('reply times follow the player language', () => {
  setLanguage('fr');
  assert.equal(read(20), 'À l’instant');
  assert.equal(read(3 * 3600), 'il y a 3 h');
  assert.equal(read(8 * 86_400), '27 nov.');
});

/** Just enough of a document to read what richText builds: text parts and link elements. */
function parts(value: string, links = true) {
  const fragment: (string | { className: string; href?: string; textContent: string })[] = [];
  const doc = {
    createDocumentFragment: () => ({ append: (...items: typeof fragment) => fragment.push(...items) }),
    createElement: () => ({}),
  } as unknown as Document;
  richText(doc, value, { links });
  return fragment.map(part => (typeof part === 'string' ? part : `[${part.className} ${part.href ?? '-'} ${part.textContent}]`));
}

test('post and reply text links mentions, hashtags and web links, and keeps the rest as text', () => {
  assert.deepEqual(parts('@jonas_k Single take. #landscape, see https://example.com/notes.'), [
    '[mention https://x.com/jonas_k @jonas_k]',
    ' Single take. ',
    '[mention https://x.com/hashtag/landscape #landscape]',
    ', see ',
    '[text-link https://example.com/notes https://example.com/notes]',
    '.',
  ]);
  assert.deepEqual(parts('mail me at a@b.co, #1 or <b>bold</b>'), ['mail me at a@b.co, #1 or <b>bold</b>']);
  assert.deepEqual(parts('Shot with @tidelab 🌄'), ['Shot with ', '[mention https://x.com/tidelab @tidelab]', ' 🌄']);
});

test('the cards over the video mark mentions without links (they ignore the pointer)', () => {
  assert.deepEqual(parts('@FWarweg das heißt https://x.co/a', false), [
    '[mention - @FWarweg]',
    ' das heißt ',
    '[text-link - https://x.co/a]',
  ]);
});

test('the cards mark the same mentions and hashtags as the external screen', () => {
  for (const { text, marks } of CARD_MARK_CASES) {
    const found = parts(text, false)
      .filter(part => part.startsWith('[mention '))
      .map(part => part.slice('[mention - '.length, -1));
    assert.deepEqual(found, marks, text);
  }
});
