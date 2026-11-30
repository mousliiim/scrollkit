/** A symbol of the page's SVG sprite (`<symbol id="…">`), hidden from assistive technology. */
export function Icon({ name }: { name: string }) {
  return (
    <svg aria-hidden="true">
      <use href={`#${name}`} />
    </svg>
  );
}
