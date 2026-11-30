/**
 * Document Picture-in-Picture (Chrome 116+) is not part of TypeScript's DOM library yet.
 * https://wicg.github.io/document-picture-in-picture/
 */
export interface DocumentPictureInPicture extends EventTarget {
  requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
  readonly window: Window | null;
}

declare global {
  interface Window {
    readonly documentPictureInPicture?: DocumentPictureInPicture;
  }
}
