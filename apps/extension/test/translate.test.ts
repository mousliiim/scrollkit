import assert from 'node:assert/strict';
import { setLanguage } from '@scrollkit/i18n';
import { afterEach, test } from 'vitest';
import { createTranslator, languageName } from '../src/player-view/translate';

afterEach(() => setLanguage('en'));

function fakeAPI(supported: string[], failures = 0) {
  const created: string[] = [];
  let failing = failures;
  return {
    created,
    api: {
      availability: async ({ sourceLanguage }: { sourceLanguage: string }) =>
        supported.includes(sourceLanguage) ? 'downloadable' : 'unavailable',
      create: async ({
        sourceLanguage,
        targetLanguage,
        monitor,
      }: {
        sourceLanguage: string;
        targetLanguage: string;
        monitor?: (target: EventTarget) => void;
      }) => {
        if (!supported.includes(sourceLanguage)) throw new Error('NotSupportedError');
        if (failing-- > 0) throw new Error('NetworkError');
        created.push(`${sourceLanguage}>${targetLanguage}`);
        const target = new EventTarget();
        monitor?.(target);
        target.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded: 0.5 }));
        return { translate: async (text: string) => `[${targetLanguage}] ${text}` };
      },
    },
  };
}

test('offers translation for text in another language than the player, with the browser translator', async () => {
  setLanguage('fr');
  const { api, created } = fakeAPI(['ja', 'id']);
  const translator = createTranslator(api, { wait: async () => {}, target: () => 'fr' });
  assert.equal(translator.offers('ja'), true);
  assert.equal(translator.offers('fr'), false, 'already in the translation language');
  assert.equal(translator.offers('fr-ca'), false);
  assert.equal(translator.offers(undefined), false);
  assert.equal(createTranslator(undefined).offers('ja'), false, 'no translator in this browser');

  const progress: number[] = [];
  assert.equal(await translator.translate('こんにちは', 'ja', loaded => progress.push(loaded)), '[fr] こんにちは');
  assert.deepEqual(progress, [0.5], 'the model download is reported');
  await translator.translate('またね', 'ja');
  assert.equal(await translator.translate('apa kabar', 'in'), '[fr] apa kabar', "X's legacy code for Indonesian");
  assert.deepEqual(created, ['ja>fr', 'id>fr'], 'one translator per language pair');

  await assert.rejects(translator.translate('سلام', 'fa'), { unsupported: true });
  assert.equal(translator.offers('fa'), false, 'a language the browser cannot translate loses its button');
  assert.equal(languageName('ja'), 'japonais');
});

test('a failed setup (model download, expired gesture) is tried again, then reported as a failure, not a language', async () => {
  setLanguage('fr');
  const once = fakeAPI(['en'], 1);
  assert.equal(
    await createTranslator(once.api, { wait: async () => {}, target: () => 'fr' }).translate('Hello', 'en'),
    '[fr] Hello',
  );
  const always = fakeAPI(['en'], 5);
  const translator = createTranslator(always.api, { wait: async () => {}, target: () => 'fr' });
  await assert.rejects(translator.translate('Hello', 'en'), { unsupported: false });
  assert.equal(translator.offers('en'), true, 'English keeps its button: the next click tries again');
});

test("the translation language is the reader's, not the player's", async () => {
  setLanguage('fr');
  const { api, created } = fakeAPI(['ru', 'fr']);
  let target = 'es';
  const translator = createTranslator(api, { wait: async () => {}, target: () => target });
  assert.equal(translator.offers('fr'), true, 'French text, Spanish reader');
  assert.equal(await translator.translate('Привет', 'ru'), '[es] Привет');
  target = 'zh-Hant';
  assert.equal(translator.offers('zh'), true, 'Simplified and Traditional Chinese stay apart');
  target = 'pt';
  assert.equal(translator.offers('pt-br'), false);
  assert.deepEqual(created, ['ru>es']);
});
