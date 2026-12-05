/**
 * Mentions and hashtags set in bold on the cards over the video, shared by the player's tests (Watch, Unicode
 * regular expressions) and the external screen's tests (ES5 runtime). Both must mark the same tokens.
 */
export const CARD_MARK_CASES: readonly { text: string; marks: readonly string[] }[] = [
  { text: '@ridge_line <b>hi</b> mail@example.com #dawn', marks: ['@ridge_line', '#dawn'] },
  { text: 'Merci @Jonas_K ! #été à Paris, #ça_va.', marks: ['@Jonas_K', '#été', '#ça_va'] },
  { text: '#1 et #2026, mais #2026paris', marks: ['#2026paris'] },
  // Links come first: a mention or an anchor inside a URL is part of the link.
  { text: 'Voir https://example.com/@user/#top et @real', marks: ['@real'] },
  // X handles are 1–15 ASCII letters, digits or underscores.
  { text: '@a_very_long_handle_name ne compte pas', marks: [] },
  { text: '@Léa n’est pas un identifiant X', marks: [] },
  { text: 'a#b x@y &#39; c’est#non', marks: [] },
  { text: 'Shot with @tidelab 🌄 #dawn🌄 #love❤️', marks: ['@tidelab', '#dawn', '#love'] },
  { text: '日本語 #東京 と @yuki_t', marks: ['#東京', '@yuki_t'] },
  { text: 'منظر #رائع جداً', marks: ['#رائع'] },
];
