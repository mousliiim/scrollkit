function televisionPlatform(ua: string): string {
  if (/Tizen/i.test(ua)) return 'Samsung TV';
  if (/Web0S|webOS/i.test(ua)) return 'LG TV';
  if (/Hisense|VIDAA/i.test(ua)) return 'Hisense TV';
  if (/Android TV|AFT[A-Z]|GoogleTV|BRAVIA/i.test(ua)) return 'Android TV';
  return /HbbTV|Smart[ -]?TV/i.test(ua) ? 'TV' : '';
}

export function isTelevision(userAgent: string | undefined): boolean {
  return Boolean(televisionPlatform((userAgent ?? '').slice(0, 512)));
}

function devicePlatform(ua: string): string {
  if (/PlayStation/i.test(ua)) return 'PlayStation';
  if (/Xbox/i.test(ua)) return 'Xbox';
  const television = televisionPlatform(ua);
  if (television) return television;
  if (/iPhone/i.test(ua)) return 'iPhone';
  if (/iPad/i.test(ua)) return 'iPad';
  if (/Android/i.test(ua)) return 'Android';
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'Mac';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  return /Linux/i.test(ua) ? 'Linux' : '';
}

/**
 * Approximate browser label from a User-Agent, so people recognize their devices ("Safari · iPhone"). Only a coarse
 * family and platform are kept; the full string is never stored. A User-Agent is a hint, never a capability.
 */
export function browserLabel(userAgent: string | undefined): string {
  const ua = (userAgent ?? '').slice(0, 512);
  const family = /Edg\//.test(ua)
    ? 'Edge'
    : /SamsungBrowser/.test(ua)
      ? 'Samsung Internet'
      : /Firefox\/|FxiOS/.test(ua)
        ? 'Firefox'
        : /OPR\//.test(ua)
          ? 'Opera'
          : /Chrome\/|CriOS/.test(ua)
            ? 'Chrome'
            : /Safari\//.test(ua)
              ? 'Safari'
              : '';
  return [family, devicePlatform(ua)].filter(Boolean).join(' · ').slice(0, 48);
}
