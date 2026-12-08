/**
 * Static markup of the player tools: the transport button and its menu, the video's own context menu, and the
 * layers of the stage (annotations, zoom badge, drawing toolbar, capture workshop). Every interpolation is a
 * constant; labels are catalog phrases localized with the rest of the player.
 */
import { type IconName, icon } from '@scrollkit/ui';

/** Drawing colors: neutral first, then the colors people expect from a marker set. */
export const DRAW_COLORS: readonly (readonly [value: string, label: string])[] = [
  ['#ffffff', 'White'],
  ['#ff4d4f', 'Red'],
  ['#ffc53d', 'Yellow'],
  ['#2fd27a', 'Green'],
  ['#1d9bf0', 'Blue'],
  ['#0f1419', 'Black'],
];

/** Stroke widths in screen pixels at the moment of drawing (a stroke drawn while zoomed is finer on the picture). */
export const DRAW_WIDTHS: readonly (readonly [value: string, pixels: number, label: string])[] = [
  ['thin', 2, 'Thin'],
  ['medium', 4, 'Medium'],
  ['thick', 8, 'Thick'],
];

export const DRAW_TOOLS: readonly (readonly [tool: string, glyph: IconName, label: string, key: string])[] = [
  ['pen', 'draw', 'Pen', '1'],
  ['highlighter', 'highlighter', 'Highlighter', '2'],
  ['arrow', 'arrow-tool', 'Arrow', '3'],
  ['rectangle', 'rectangle', 'Rectangle', '4'],
  ['ellipse', 'ellipse', 'Ellipse', '5'],
  ['eraser', 'eraser', 'Eraser', '6'],
];

const toolButton = (name: string, glyph: IconName, title: string, extra = '') =>
  `<button type="button" class="button tool-button" data-tool="${name}" title="${title}" aria-label="${title}"${extra}>${icon(glyph)}</button>`;

/** A menu row; its shortcut on the right is a key cap, or quiet text for a gesture ("2× right-click"). */
const menuRow = (name: string, glyph: IconName, label: string, key: string, extra = '') =>
  `<button type="button" class="choice tool-choice" data-tool="${name}"${extra}>${icon(glyph)}<span>${label}</span>${
    key.includes(' ') ? `<small class="tool-gesture">${key}</small>` : `<kbd>${key}</kbd>`
  }</button>`;

/** Transport button opening the tools menu. */
export const toolsButton = `<button type="button" class="button" data-menu="tools" aria-controls="menu-tools" aria-expanded="false" title="Zoom, capture and draw" aria-label="Zoom, capture and draw">${icon('tools')}</button>`;

/** The tools menu (transport) and the video's context menu (right click on the picture). */
export const toolsMenus = `
  <section class="flyout tools-menu" id="menu-tools" aria-label="Video tools" hidden>
    <p class="flyout-heading">Video tools</p>
    ${menuRow('zoom-in', 'zoom-in', 'Zoom in', '+')}
    ${menuRow('zoom-reset', 'zoom-out', 'Reset zoom', 'Esc', ' hidden')}
    ${menuRow('capture', 'camera', 'Capture image', 'S')}
    ${menuRow('draw', 'draw', 'Draw on the video', 'D', ' aria-pressed="false"')}
    <p class="tools-hint">Double right-click the video to zoom where you point.</p>
  </section>
  <section class="flyout tools-menu" id="menu-video" aria-label="Video" hidden>
    ${menuRow('zoom-here', 'zoom-in', 'Zoom here', '2× right-click')}
    ${menuRow('zoom-reset', 'zoom-out', 'Reset zoom', 'Esc', ' hidden')}
    ${menuRow('capture', 'camera', 'Capture image', 'S')}
    ${menuRow('draw', 'draw', 'Draw on the video', 'D', ' aria-pressed="false"')}
    <p class="tools-hint">Right-click again for the browser menu.</p>
  </section>
  <section class="flyout draw-style" id="menu-draw-style" aria-label="Color and thickness" hidden>
    <p class="flyout-heading">Color</p>
    <div class="draw-swatches">${DRAW_COLORS.map(
      ([value, label]) =>
        `<button type="button" class="draw-swatch" data-draw-color="${value}" aria-pressed="false" title="${label}" aria-label="${label}" style="--swatch:${value}"></button>`,
    ).join('')}</div>
    <p class="flyout-heading">Thickness</p>
    <div class="draw-widths">${DRAW_WIDTHS.map(
      ([value, pixels, label]) =>
        `<button type="button" class="draw-width" data-draw-width="${value}" aria-pressed="false" title="${label}" aria-label="${label}"><i style="--width:${pixels}px"></i></button>`,
    ).join('')}</div>
  </section>`;

/** Layers of the stage, above the video and under the transport. */
export const toolsStage = `
  <div class="tool-clip"><div class="tool-layer" aria-hidden="true"><svg class="annotations" xmlns="http://www.w3.org/2000/svg"></svg></div></div>
  <span class="tool-anchor" aria-hidden="true"></span>
  <div class="zoom-badge" role="group" aria-label="Zoom" hidden>
    <span class="zoom-map" aria-hidden="true"><i></i></span>
    ${toolButton('zoom-out', 'zoom-out', 'Zoom out (-)')}
    <output class="zoom-level" aria-live="polite">1×</output>
    ${toolButton('zoom-in', 'zoom-in', 'Zoom in (+)')}
    <span class="zoom-separator" aria-hidden="true"></span>
    ${toolButton('zoom-reset', 'reset', 'Reset zoom (Esc)')}
  </div>
  <div class="draw-bar" role="toolbar" aria-label="Drawing tools" hidden>
    <div class="draw-group">${DRAW_TOOLS.map(([tool, glyph, label, key]) =>
      toolButton(`draw-${tool}`, glyph, `${label} (${key})`, ' aria-pressed="false"'),
    ).join('')}</div>
    <span class="draw-separator" aria-hidden="true"></span>
    <button type="button" class="button tool-button draw-style-button" data-menu="draw-style" aria-controls="menu-draw-style" aria-expanded="false" title="Color and thickness" aria-label="Color and thickness"><i class="draw-current"></i></button>
    <span class="draw-separator" aria-hidden="true"></span>
    ${toolButton('draw-undo', 'undo', 'Undo (Ctrl+Z)')}
    ${toolButton('draw-redo', 'redo', 'Redo (Ctrl+Shift+Z)')}
    ${toolButton('draw-clear', 'trash', 'Clear drawings')}
    <span class="draw-separator" aria-hidden="true"></span>
    ${toolButton('draw', 'close', 'Stop drawing (D)')}
  </div>
  <section class="capture" role="dialog" aria-labelledby="capture-title" data-own-keys hidden>
    <header class="capture-head">
      ${icon('scan')}<h2 class="capture-title" id="capture-title">Capture image</h2>
      <span class="capture-hint">Drag over the image to select an area.</span>
    </header>
    <div class="capture-body">
      <div class="capture-frame">
        <canvas class="capture-image"></canvas>
        <svg class="capture-drawings" xmlns="http://www.w3.org/2000/svg" aria-hidden="true"></svg>
        <div class="capture-selection" tabindex="0" role="group" aria-roledescription="selection" aria-label="Selected area. Arrow keys move it, Alt and the arrow keys resize it.">
          <i data-handle="nw"></i><i data-handle="n"></i><i data-handle="ne"></i><i data-handle="e"></i>
          <i data-handle="se"></i><i data-handle="s"></i><i data-handle="sw"></i><i data-handle="w"></i>
          <span class="capture-size"></span>
        </div>
      </div>
      <p class="capture-status" role="status" hidden></p>
    </div>
    <footer class="capture-foot">
      <span class="capture-meta"></span>
      <div class="capture-scope" role="group" aria-label="Area">
        <button type="button" class="button" data-capture="whole" aria-pressed="false">${icon('scan')}<span>Whole image</span></button>
        <button type="button" class="button" data-capture="visible" aria-pressed="false" hidden>${icon('zoom-in')}<span>Zoomed area</span></button>
        <button type="button" class="button" data-capture="drawings" aria-pressed="true" hidden>${icon('draw')}<span>Drawings</span></button>
      </div>
      <span class="capture-spacer"></span>
      <button type="button" class="button" data-capture="cancel" title="Cancel (Esc)">Cancel</button>
      <button type="button" class="button" data-capture="download" title="Download as PNG">${icon('download')}<span>Download</span></button>
      <button type="button" class="button capture-primary" data-capture="copy" title="Copy image (Enter)">${icon('copy')}<span>Copy</span></button>
    </footer>
  </section>`;
