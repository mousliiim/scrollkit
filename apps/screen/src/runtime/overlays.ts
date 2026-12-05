/**
 * Overlays of the screen: post caption, subtitle, fullscreen comment card. Text only (`textContent`), images only
 * from validated avatar addresses. ES5 style: compiled into screen-boot.js.
 */
import { currentLanguage } from './messages';

export interface OverlayComment {
  id?: string;
  author?: string;
  name?: string;
  avatar?: string;
  text?: string;
  date?: string;
  [stat: string]: unknown;
}

export interface OverlayMedia {
  subtitle?: string;
  author?: string;
  name?: string;
  text?: string;
  avatar?: string;
  date?: string;
  screenComment?: OverlayComment | null;
  key?: string;
  commentSize?: number;
  commentTransparency?: number;
  [stat: string]: unknown;
}

/** The post card shows when a video starts, then fades so it does not cover the video for good. */
var CAPTION_FOR = 7000;

function setTransform(node: HTMLElement, value: string): void {
  var style = node.style as CSSStyleDeclaration & { webkitTransform?: string };
  style.transform = value;
  style.webkitTransform = value;
}

/** Card look chosen on the phone: background opacity for both cards, size for the comment (top right). */
function applyCardSettings(caption: HTMLElement, comment: HTMLElement, media: OverlayMedia): void {
  var size = typeof media.commentSize === 'number' && isFinite(media.commentSize) ? media.commentSize : 100;
  var transparency =
    typeof media.commentTransparency === 'number' && isFinite(media.commentTransparency) ? media.commentTransparency : 30;
  var background = 'rgba(16, 16, 16, ' + Math.max(0.1, Math.min(1, 1 - transparency / 100)) + ')';
  caption.style.backgroundColor = background;
  comment.style.backgroundColor = background;
  setTransform(comment, size === 100 ? '' : 'scale(' + Math.max(0.5, Math.min(1.4, size / 100)) + ')');
}

function element(id: string): HTMLElement {
  var found = document.getElementById(id);
  if (!found) throw new Error('Missing #' + id);
  return found;
}

export function write(node: HTMLElement, value: string): void {
  if (node.textContent !== value) node.textContent = value;
}

/**
 * Characters that continue a word: everything but spaces, ASCII punctuation (except `_`), Latin-1 symbols, general
 * and CJK punctuation, symbols and dingbats, and astral characters (emoji). ES5 has no `\p{L}`: this approximates
 * the player's Unicode rule closely enough for hashtags in any script.
 */
var WORD_CLASS =
  '[^\\s!-/:-@\\[-^`{-~\\u00A0-\\u00BF\\u00D7\\u00F7\\u2000-\\u206F\\u2190-\\u2BFF\\u2E00-\\u2E7F\\u3000-\\u303F\\uD800-\\uDFFF\\uFF00-\\uFF0F\\uFF1A-\\uFF20]';
var WORD = new RegExp(WORD_CLASS);
/** Same tokens as the player's rich text: web links first (left as they are), X handles, hashtags with a letter. */
var RICH = new RegExp(
  'https?://[^\\s<>"]+[^\\s<>".,;:!?)\\]\'\\u2019]|@[A-Za-z0-9_]{1,15}(?![A-Za-z0-9_])|#' + WORD_CLASS + '+',
  'g',
);

function marked(value: string, start: number, token: string): boolean {
  var first = token.charAt(0);
  if (first !== '@' && first !== '#') return false;
  var before = start ? value.charAt(start - 1) : '';
  if (before && (WORD.test(before) || before === (first === '@' ? '@' : '&'))) return false;
  if (first === '@') return !WORD.test(value.charAt(start + token.length));
  // A hashtag needs a letter: `#1` and `#2026` are not hashtags.
  return /[^0-9_]/.test(token.slice(1));
}

/** Same as `write`, with @mentions and #hashtags in bold (text nodes and <b> only, never markup from the post). */
export function writeRich(node: HTMLElement, value: string): void {
  if (node.textContent === value) return;
  while (node.firstChild) node.removeChild(node.firstChild);
  RICH.lastIndex = 0;
  var last = 0;
  var match = RICH.exec(value);
  while (match) {
    var start = match.index;
    if (marked(value, start, match[0])) {
      if (start > last) node.appendChild(document.createTextNode(value.slice(last, start)));
      var mark = document.createElement('b');
      mark.className = 'mention';
      mark.appendChild(document.createTextNode(match[0]));
      node.appendChild(mark);
      last = start + match[0].length;
    }
    match = RICH.exec(value);
  }
  if (last < value.length) node.appendChild(document.createTextNode(value.slice(last)));
}

/** Compact counts ("1.2K") where Intl supports it, plain numbers otherwise. */
function count(value: number): string {
  try {
    var intl = (
      window as { Intl?: { NumberFormat?: new (locale?: string, options?: object) => { format(value: number): string } } }
    ).Intl;
    if (intl && intl.NumberFormat) return new intl.NumberFormat(currentLanguage(), { notation: 'compact' }).format(value);
  } catch (_error) {}
  return String(value);
}

function showDate(node: HTMLElement, value: string | undefined): void {
  var timestamp = value ? Date.parse(value) : NaN;
  node.hidden = !isFinite(timestamp);
  var text = '';
  if (isFinite(timestamp)) {
    try {
      text = new Date(timestamp).toLocaleString(currentLanguage(), {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
    } catch (_error) {
      text = new Date(timestamp).toLocaleString();
    }
  }
  write(node, text);
}

/** Shows the counts present in `value` (one span per count, its number in a <b>); hides the row otherwise. */
function showStats(container: HTMLElement, attribute: string, value: { [key: string]: unknown }): void {
  var visible = false;
  var spans = container.getElementsByTagName('span');
  for (var index = 0; index < spans.length; index++) {
    var span = spans[index];
    if (!span) continue;
    var stat = value[span.getAttribute(attribute) || ''];
    var valid = typeof stat === 'number' && isFinite(stat) && stat >= 0;
    span.hidden = !valid;
    var bold = span.getElementsByTagName('b')[0];
    if (bold) write(bold, valid ? count(stat as number) : '');
    if (valid) visible = true;
  }
  container.hidden = !visible;
}

function setAvatar(image: HTMLImageElement, value: string | undefined): void {
  var src = value && /^https:\/\/pbs\.twimg\.com\//.test(value) ? value : '';
  if ((image.getAttribute('src') || '') === src) return;
  image.hidden = !src;
  if (src) image.src = src;
  else image.removeAttribute('src');
}

export function createOverlays() {
  var caption = element('caption');
  var subtitle = element('subtitle');
  var author = element('author');
  var authorName = element('author-name');
  var avatar = element('author-avatar') as HTMLImageElement;
  var initial = element('avatar-letter');
  var text = element('text');
  var captionTime = element('caption-time');
  var captionStats = element('caption-stats');
  var comment = element('screen-comment');
  var commentLetter = element('comment-letter');
  var commentAvatar = element('comment-avatar') as HTMLImageElement;
  var commentName = element('comment-name');
  var commentHandle = element('comment-handle');
  var commentTime = element('comment-time');
  var commentText = element('comment-text');
  var commentStats = element('comment-stats');
  var shownComment = '';
  var captionKey = '';
  var captionTimer = 0;
  function fadeCaption(faded: boolean): void {
    var classes = caption.className.replace(/(^|\s)is-faded(\s|$)/g, ' ').replace(/^\s+|\s+$/g, '');
    caption.className = faded ? (classes ? classes + ' ' : '') + 'is-faded' : classes;
  }
  avatar.addEventListener('error', function () {
    avatar.hidden = true;
  });

  function showComment(value: OverlayComment | null | undefined): void {
    if (!value) {
      shownComment = '';
      comment.hidden = true;
      return;
    }
    var id = String(value.id || '');
    comment.hidden = false;
    if (shownComment === id) return;
    shownComment = id;
    write(commentName, value.name || (value.author ? '@' + value.author : 'X'));
    write(commentHandle, value.name && value.author ? '@' + value.author : '');
    write(commentLetter, (value.name || value.author || 'X').charAt(0).toUpperCase());
    writeRich(commentText, value.text || '');
    setAvatar(commentAvatar, value.avatar);
    showDate(commentTime, value.date);
    showStats(commentStats, 'data-comment-stat', value);
  }

  return {
    show: function (media: OverlayMedia | null): void {
      if (!media) {
        captionKey = '';
        window.clearTimeout(captionTimer);
        caption.hidden = true;
        subtitle.hidden = true;
        avatar.hidden = true;
        showComment(null);
        return;
      }
      subtitle.hidden = !media.subtitle;
      write(subtitle, media.subtitle || '');
      caption.hidden = !media.author && !media.name && !media.text;
      write(authorName, media.name || (media.author ? '@' + media.author : 'X'));
      write(author, media.name && media.author ? '@' + media.author : '');
      write(initial, (media.name || media.author || 'X').charAt(0).toUpperCase());
      text.hidden = !media.text;
      writeRich(text, media.text || '');
      setAvatar(avatar, media.avatar);
      showDate(captionTime, media.date);
      showStats(captionStats, 'data-caption-stat', media);
      showComment(media.screenComment);
      applyCardSettings(caption, comment, media);
      // A new video shows its post card again for a few seconds.
      var key = typeof media.key === 'string' ? media.key : '';
      if (key !== captionKey) {
        captionKey = key;
        fadeCaption(false);
        window.clearTimeout(captionTimer);
        captionTimer = window.setTimeout(function () {
          fadeCaption(true);
        }, CAPTION_FOR);
      }
    },
  };
}
