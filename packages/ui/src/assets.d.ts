/** Vite asset imports used by the UI package (raw SVG markup). */
declare module '*.svg?raw' {
  const markup: string;
  export default markup;
}

/** Vite asset imports inlined as data URLs. */
declare module '*.svg?inline' {
  const url: string;
  export default url;
}
