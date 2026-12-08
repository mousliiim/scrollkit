import { createElement, type ReactElement } from 'react';
import { type IconName, iconMarkup } from '../icons';

const SHAPE = /<(path|circle|rect|line|polyline|polygon|ellipse)\b([^>]*)\/>/g;
const ATTRIBUTE = /([a-z][a-z0-9-]*)="([^"]*)"/g;
const camel = (name: string) => name.replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());

/** React elements of a Lucide icon, rebuilt from its shapes (no HTML injection). */
function shapes(name: IconName): ReactElement[] {
  return [...iconMarkup(name).matchAll(SHAPE)].map(([, tag = 'path', attributes = ''], index) => {
    const props: Record<string, string | number> = { key: index };
    for (const [, key = '', value = ''] of attributes.matchAll(ATTRIBUTE)) props[camel(key)] = value;
    return createElement(tag, props);
  });
}

/** A Lucide icon from the shared set, hidden from assistive technology (the control carries the label). */
export function LucideIcon({ name, className }: { name: IconName; className?: string }) {
  return (
    <span className={className ? `sk-icon ${className}` : 'sk-icon'} aria-hidden="true">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        focusable="false"
        aria-hidden="true"
      >
        {shapes(name)}
      </svg>
    </span>
  );
}
