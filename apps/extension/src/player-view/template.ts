/**
 * Markup of the player Shadow DOM. Kept as a template string: it is parsed once per page, then the view
 * updates nodes in place. Every interpolation is a constant (icons, catalog phrases, data URLs).
 *
 * Layout (wide window): flat header · video stage with its transport · the post under the stage ·
 * a stable side column with three tabs (Up next, Replies, History). Narrow windows and the mini player
 * stack the same regions; see player.css.
 */
import { icon } from '@scrollkit/ui';
import { button, choice, menu, menuButton, SHORTCUTS } from './markup';
import { speedPanel } from './speed-controls';
import { toolsButton, toolsMenus, toolsStage } from './tools/markup';

/** Auto-scroll speeds of the replies panel, as multiples of the default pace. */
export const REPLIES_SPEEDS = ['0.5', '0.75', '1', '1.5', '2'] as const;

export interface PlayerBrand {
  /** Official mark for dark and light backgrounds. */
  markDark: string;
  markLight: string;
}

/** Flat on/off switch: position, track and label carry the state, not color alone. */
const toggle = (action: string, label: string, title: string) =>
  `<button type="button" class="button switch" data-action="${action}" aria-pressed="false" title="${title}" aria-label="${title}"><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span><span class="switch-label">${label}</span></button>`;

const tab = (name: string, panel: string, label: string, title: string, extra = '') =>
  `<button type="button" role="tab" class="panel-tab" id="tab-${panel}" data-action="${name}" aria-controls="${panel}" aria-selected="false" tabindex="-1" title="${title}" aria-label="${title}"><span class="tab-label">${label}</span>${extra}</button>`;

export function playerMarkup({ markDark, markLight }: PlayerBrand): string {
  return `
    <div class="shell" role="dialog" aria-label="ScrollKit" tabindex="-1">
      <header class="top">
        <div class="top-start">
          <button type="button" class="button back" data-action="close" title="Back to feed (Esc)" aria-label="Back to feed (Esc)">${icon('back')}</button>
          <div class="brand">
            <img class="brand-mark" data-logo="dark" src="${markDark}" alt="">
            <img class="brand-mark" data-logo="light" src="${markLight}" alt="">
            <strong class="brand-name">ScrollKit</strong>
          </div>
        </div>
        <form class="search" role="search" aria-label="Search videos on X" hidden>
          <button type="button" class="button search-open" title="Search (/)" aria-label="Search (/)">${icon('search')}</button>
          <div class="search-box">
            <button type="button" class="button search-back" title="Close search" aria-label="Close search">${icon('back')}</button>
            <div class="search-field">
              ${icon('search')}
              <input type="search" class="search-input" role="combobox" aria-label="Search videos on X" aria-autocomplete="list" aria-expanded="false" aria-controls="search-suggestions" autocomplete="off" spellcheck="false" enterkeyhint="search" maxlength="120" placeholder="Search videos on X">
              <button type="button" class="search-clear" title="Clear" aria-label="Clear" hidden>${icon('close')}</button>
              <kbd class="search-key" aria-hidden="true">/</kbd>
              <button type="submit" class="button search-submit" title="Search" aria-label="Search">${icon('arrow-right')}</button>
            </div>
            <div class="search-suggestions" id="search-suggestions" role="listbox" aria-label="Recent searches" hidden></div>
          </div>
        </form>
        <div class="tools">
          ${button('shuffle', 'Start a random feed', 'Random feed')}
          ${menuButton('remote', 'Phone remote and screens', `${icon('phone')}<span class="remote-dot" data-state="off"></span><span class="remote-screen-chip" hidden>${icon('cast')}<span>External screen</span></span>`)}
          ${menuButton('appearance', 'Player settings', icon('settings'))}
        </div>
      </header>
      <main class="layout">
        <section class="viewer-column" aria-label="Video feed">
        <div class="stage" id="video-stage" tabindex="-1">
          <div class="ambient" aria-hidden="true"><canvas class="ambient-fill" width="12" height="7"></canvas></div>
          <div class="track" aria-label="Video feed">
            <div class="empty">${icon('reels')}<span role="status">Looking for unseen videos…</span><button type="button" class="button" data-action="retry" hidden>Find more</button></div>
          </div>
          ${toolsStage}
          <div class="stage-skeleton" aria-hidden="true">
            <span class="skeleton-progress"></span>
            <span class="skeleton-group"><i class="dot"></i><i class="dot"></i><i class="dot"></i><i class="pill"></i></span>
            <span class="skeleton-group"><i class="pill short"></i><i class="dot"></i><i class="dot"></i><i class="dot"></i></span>
          </div>
          <div class="stage-nav" aria-label="Navigate videos">
            ${button('up', 'Previous video (↑)')}
            ${button('down', 'Next video (↓)')}
          </div>
          <aside class="fullscreen-post-caption overlay-card" aria-label="Original video post" aria-hidden="true" inert hidden>
            <header class="overlay-head">
              <div class="fullscreen-post-avatar overlay-avatar" aria-hidden="true"><span></span><img alt="" hidden></div>
              <div class="overlay-identity">
                <strong class="fullscreen-post-author"></strong>
                <span class="overlay-meta"><span class="fullscreen-post-handle"></span><time></time></span>
              </div>
            </header>
            <p class="fullscreen-post-text"></p>
            <div class="fullscreen-post-stats overlay-stats">
              <span class="fullscreen-post-stat" data-stat="like" aria-label="Likes">${icon('like')}<span data-count></span></span>
              <span class="fullscreen-post-stat" data-stat="repost" aria-label="Reposts">${icon('repost')}<span data-count></span></span>
              <span class="fullscreen-post-stat" data-stat="bookmark" aria-label="Bookmarks">${icon('bookmark')}<span data-count></span></span>
            </div>
          </aside>
          <aside class="fullscreen-comment overlay-card" aria-label="On-screen comments" hidden>
            <header class="fullscreen-comment-head overlay-head">
              <div class="fullscreen-comment-avatar overlay-avatar"><span></span><img alt="" hidden></div>
              <div class="fullscreen-comment-identity overlay-identity">
                <strong></strong>
                <span class="overlay-meta"><span class="fullscreen-comment-handle"></span><time></time></span>
              </div>
            </header>
            <span class="fullscreen-comment-paused" hidden>Paused</span>
            <p></p>
            <div class="fullscreen-comment-stats overlay-stats">
              <span class="fullscreen-comment-stat" data-stat="like" aria-label="Likes">${icon('like')}<span data-count></span></span>
              <span class="fullscreen-comment-stat" data-stat="repost" aria-label="Reposts">${icon('repost')}<span data-count></span></span>
              <span class="fullscreen-comment-stat" data-stat="bookmark" aria-label="Bookmarks">${icon('bookmark')}<span data-count></span></span>
            </div>
          </aside>
          <div class="controls" hidden>
            <div class="seekbar">
              <input class="seek" type="range" min="0" max="0" step="0.1" value="0" aria-label="Seek video" disabled>
              <i class="loop-mark" hidden></i><i class="loop-mark" hidden></i>
            </div>
            <div class="control-row">
              ${button('play', 'Play (Space)')}
              <button type="button" class="button" data-action="down" data-role="next" title="Next video (↓)" aria-label="Next video (↓)">${icon('next')}</button>
              <div class="sound">${button('volume', 'Mute (M)')}<input class="volume" type="range" min="0" max="1" step="0.05" value="1" aria-label="Volume"></div>
              <span class="time"><span class="time-current">0:00</span><span class="time-total"> / 0:00</span></span>
              <span class="control-spacer"></span>
              ${toolsButton}
              ${menuButton('captions', 'Subtitles', icon('captions'))}
              ${menuButton('speed', 'Playback speed', '<span>1×</span>')}
              ${button('fullscreen-comments', 'Show on-screen comments', 'On-screen comments')}
              ${button('fullscreen-comments-pause', 'Pause on-screen comments', 'Pause comments')}
              ${button('framing', 'Fill video frame (V)', 'Fit')}
              ${button('cinema', 'Cinema mode (C)', 'Cinema')}
              ${button('float', 'Open floating player')}
              ${button('fullscreen', 'Fullscreen (F)')}
            </div>
          </div>
          ${menu('speed', 'Playback speed', speedPanel)}
          ${menu(
            'captions',
            'Subtitles',
            `${choice('caption-mode', 'off', 'Subtitles off')}
            ${choice('caption-mode', 'original', 'Original subtitles')}
            <div class="caption-translate-row">
              ${choice('caption-mode', 'translated', 'Translated into')}
              <select class="caption-target" aria-label="Translation language"></select>
            </div>
            <p class="caption-note" hidden></p>`,
          )}
          <div class="notice" role="status" hidden></div>
        </div>
        </section>
        <div class="split" role="separator" aria-label="Video and replies split" aria-controls="video-stage" aria-orientation="horizontal" aria-valuemin="24" aria-valuemax="72" aria-valuenow="40" tabindex="0"></div>
        <div class="post-skeleton" aria-hidden="true">
          <span class="skeleton-author"><i class="avatar"></i><span><i class="line"></i><i class="line short"></i></span></span>
          <span class="skeleton-actions"><i class="pill wide"></i><i class="pill"></i><i class="pill"></i></span>
          <i class="skeleton-text"></i>
        </div>
        <section class="post-bar" aria-labelledby="post-title" hidden>
          <h2 id="post-title" class="visually-hidden">Post</h2>
          <div class="post">
            <div class="post-row">
              <div class="post-author">
                <button type="button" class="post-avatar" aria-controls="menu-profile" aria-expanded="false" title="Author profile" aria-label="Author profile"></button>
                <div class="post-identity">
                  <span class="post-name"><a class="author" target="_blank" rel="noopener"></a><span class="post-verified verified-mark" title="Verified account" aria-label="Verified account" role="img" hidden>${icon('verified')}</span></span>
                  <span class="post-meta"><span class="post-handle"></span><span class="account-origin post-origin" hidden></span><time class="post-date"></time></span>
                </div>
              </div>
              <div class="engagement" aria-label="Post actions">
                <div class="engagement-group">
                  ${button('like', 'Like', 'Like')}
                  ${button('repost', 'Repost', 'Repost')}
                  ${button('bookmark', 'Bookmark', 'Bookmark')}
                </div>
                ${button('share', 'Copy post link', 'Share')}
                <a class="button external" target="_blank" rel="noopener" title="Open post on X" aria-label="Open post on X"><span>Open on X</span>${icon('external')}</a>
              </div>
            </div>
            <div class="post-text">
              <p class="caption" dir="auto"></p>
              <button type="button" class="caption-more" aria-expanded="false" hidden>Show more</button>
              <div class="caption-translate"></div>
            </div>
          </div>
        </section>
        <aside class="side" aria-label="Up next, replies and history">
          <div class="side-tabs">
            <div class="tab-list" role="tablist" aria-label="Panels">
              ${tab('up-next', 'up-next', 'Up next', 'Up next')}
              ${tab('replies', 'thread', 'Replies', 'Replies (R)', '<span class="replies-count" hidden></span>')}
              ${tab('history', 'history', 'History', 'History (H)')}
              <span class="tab-separator" aria-hidden="true"></span>
              ${tab('x-feed', 'x-feed', 'X feed', 'Your X home feed (X)')}
            </div>
            <button type="button" class="button side-collapse" data-action="collapse-panel" aria-expanded="false" title="Hide panel" aria-label="Hide panel">${icon('down')}</button>
          </div>
          <section class="up-next side-panel" id="up-next" role="tabpanel" aria-labelledby="tab-up-next">
            <header class="panel-header">
              <p class="up-next-source"><strong>Feed</strong><span class="up-next-origin"></span></p>
              ${toggle('auto-next', 'Autoplay', 'Play the next video when this one ends')}
            </header>
            <div class="thread-scroll" role="region" aria-label="Next videos in this feed" tabindex="0">
              <ol class="up-next-list"></ol>
              <p class="thread-status up-next-empty" role="status">The next videos of this feed appear here.</p>
              <button type="button" class="button up-next-retry" data-action="retry" hidden>Find more</button>
            </div>
          </section>
          <section class="thread side-panel" id="thread" role="tabpanel" aria-labelledby="tab-thread" hidden>
            <header class="thread-header panel-header">
              <div class="thread-actions">
                ${toggle('auto', 'Auto-scroll', 'Auto-scroll replies (A)')}
                ${menuButton('replies-speed', 'Auto-scroll speed', `<span class="replies-speed-label">1×</span>${icon('down')}`)}
              </div>
              <a class="button thread-open" target="_blank" rel="noopener" title="Open conversation on X" aria-label="Open conversation on X">${icon('external')}</a>
            </header>
            <div class="thread-scroll" role="region" aria-label="Replies list" tabindex="0">
              <ul class="reply-list"></ul>
              <div class="reply-skeleton" aria-hidden="true" hidden></div>
              <p class="thread-status" role="status" hidden></p>
              <button type="button" class="button more" data-action="more" hidden></button>
            </div>
            <a class="thread-link" target="_blank" rel="noopener"><span>Read on X</span>${icon('external')}</a>
          </section>
          <section class="history side-panel" id="history" role="tabpanel" aria-labelledby="tab-history" hidden>
            <header class="panel-header">
              <p class="history-subtitle">Watched in this session</p>
              <span class="history-count" hidden></span>
            </header>
            <div class="thread-scroll" role="region" aria-label="Videos watched in this session" tabindex="0">
              <ol class="history-list"></ol>
              <p class="thread-status history-empty" role="status">Videos you watch appear here.</p>
            </div>
          </section>
          <section class="x-feed side-panel" id="x-feed" role="tabpanel" aria-labelledby="tab-x-feed" hidden>
            <header class="panel-header">
              <p class="up-next-source"><strong>Feed</strong><span>For you · X</span></p>
              <button type="button" class="button feed-refresh" data-action="feed-refresh" title="Show new posts" aria-label="Show new posts">${icon('refresh')}<span>New posts</span></button>
            </header>
            <div class="thread-scroll" role="region" aria-label="Posts of your X home feed" tabindex="0">
              <ol class="feed-list"></ol>
              <p class="thread-status feed-status" role="status" hidden></p>
              <button type="button" class="button feed-retry" data-action="feed-refresh" hidden>Retry</button>
            </div>
            <div class="feed-thread">
              <header class="panel-header feed-thread-head">
                <button type="button" class="button feed-thread-back" data-action="feed-thread-close" title="Back to your X feed (Esc)" aria-label="Back to your X feed (Esc)">${icon('back')}</button>
                <h3 class="feed-thread-title">Post</h3>
              </header>
              <div class="thread-scroll feed-thread-scroll" role="region" aria-label="Post and its replies" tabindex="0">
                <ol class="feed-list feed-thread-list"></ol>
                <p class="thread-status feed-thread-status" role="status" hidden></p>
                <button type="button" class="button feed-retry feed-thread-retry" data-action="feed-thread-more" hidden>Retry</button>
              </div>
            </div>
          </section>
        </aside>
        <section class="description-sheet" aria-labelledby="description-title" hidden>
          <header class="description-head">
            <h2 id="description-title" class="description-title">Description</h2>
            <button type="button" class="button description-close" title="Close (Esc)" aria-label="Close (Esc)">${icon('close')}</button>
          </header>
          <div class="description-scroll" role="region" aria-labelledby="description-title" tabindex="0">
            <div class="description-author"></div>
            <div class="description-text caption-full" dir="auto"></div>
          </div>
        </section>
      </main>
      ${menu(
        'remote',
        'Phone remote and screens',
        `<dl class="device-list">
          <div class="device-row"><dt>${icon('phone')}<span>Phone remote</span></dt><dd><span class="remote-dot" data-state="off"></span><span class="remote-line">Off</span></dd></div>
          <div class="device-row"><dt>${icon('cast')}<span>External screen</span></dt><dd><span class="screen-dot" data-state="off"></span><span class="remote-screen">None</span></dd></div>
        </dl>
        <p class="remote-help">Use the ScrollKit button in the Chrome toolbar to turn on the phone remote and add screens.</p>`,
      )}
      ${menu('quality', 'Video quality', '<div class="quality-options"></div>')}
      ${menu(
        'replies-speed',
        'Auto-scroll speed',
        REPLIES_SPEEDS.map(value => choice('replies-speed', value, `${value}×`)).join(''),
      )}
      ${menu(
        'appearance',
        'Player settings',
        `
        ${menuButton('quality', 'Video quality', `${icon('quality')}<span>Video quality</span><small class="quality-label">Auto</small>`)}
        ${button('download', 'Download video', 'Download video')}
        ${menuButton('size', 'Mini player size and framing', `${icon('size')}<span>Mini player size</span>`)}
        <button type="button" class="choice settings-auto-next" data-action="auto-next" aria-pressed="false">${icon('auto')}<span>Autoplay</span>${icon('check')}</button>
        <button type="button" class="choice settings-ambient" data-action="ambient" aria-pressed="false">${icon('ambient')}<span>Ambient light</span>${icon('check')}</button>
        <p class="flyout-heading flyout-section">Appearance</p>
        ${choice('theme', 'system', 'System', 'system')}
        ${choice('theme', 'light', 'Light', 'sun')}
        ${choice('theme', 'dark', 'Dark', 'moon')}
        <p class="flyout-heading flyout-section">Language</p>
        ${choice('language', 'en', 'English')}
        ${choice('language', 'fr', 'Français')}
        ${menuButton('help', 'Keyboard shortcuts (?)', `${icon('shortcuts')}<span>Keyboard shortcuts</span><kbd>?</kbd>`)}
      `,
      )}
      ${menu(
        'size',
        'Window size',
        `
        ${choice('resize', 'compact', 'Compact')}
        ${choice('resize', 'balanced', 'Balanced')}
        ${choice('resize', 'large', 'Large')}
        <p class="flyout-heading flyout-section">Video framing</p>
        ${choice('fit', 'contain', 'Fit')}
        ${choice('fit', 'fill', 'Fill')}
      `,
      )}
      ${menu(
        'help',
        'Keyboard shortcuts',
        `
        <dl class="shortcut-list">${SHORTCUTS.map(([task, key]) => `<div><dt>${task}</dt><dd><kbd>${key}</kbd></dd></div>`).join('')}</dl>
      `,
      )}
      <section class="flyout media-menu" id="menu-media" role="menu" aria-label="Video actions" hidden></section>
      ${toolsMenus}
      <section class="flyout profile-card" id="menu-profile" aria-label="Profile preview" hidden>
        <div class="profile-banner" aria-hidden="true"></div>
        <div class="profile-header">
          <div class="profile-photo"></div>
          <a class="button profile-open" target="_blank" rel="noopener">View profile${icon('external')}</a>
        </div>
        <div class="profile-names">
          <p class="profile-title"><strong class="profile-name"></strong><span class="profile-verified verified-mark" title="Verified account" aria-label="Verified account" role="img" hidden>${icon('verified')}</span></p>
          <span class="profile-handle"></span>
        </div>
        <p class="profile-bio" hidden></p>
        <ul class="profile-facts" hidden>
          <li class="profile-origin account-origin" hidden></li>
          <li class="profile-location" hidden>${icon('location')}<span></span></li>
          <li class="profile-joined" hidden>${icon('joined')}<span></span></li>
          <li class="profile-source" hidden>${icon('phone')}<span></span></li>
        </ul>
        <p class="profile-stats" hidden>
          <span class="profile-following"><strong></strong> <span></span></span>
          <span class="profile-followers"><strong></strong> <span></span></span>
        </p>
      </section>
    </div>`;
}
