import type { PlatformAdapter } from './adapter';
import { descriptorProblems } from './registry';

/**
 * Behavioural contract every adapter must satisfy, as a list of violations (empty when it passes).
 * Adapter packages call it from their tests with a sample publication id and handle.
 */
export function adapterContractProblems(adapter: PlatformAdapter, sample: { publication: string; handle: string }): string[] {
  const problems = descriptorProblems(adapter);
  const { origins } = adapter.descriptor;
  const home = origins[0];
  if (!home) return problems;
  const publication = adapter.publicationURL(sample.publication);
  let parsed: URL | undefined;
  try {
    parsed = new URL(publication);
  } catch {
    problems.push(`publicationURL is not a URL: ${publication}`);
  }
  if (parsed) {
    if (!origins.includes(parsed.origin)) problems.push(`publicationURL leaves the platform: ${publication}`);
    if (!adapter.matches(parsed)) problems.push('matches() rejects its own publication URL');
    if (adapter.publicationFromURL(parsed) !== sample.publication) problems.push('publicationFromURL does not round-trip');
  }
  const profile = adapter.profileURL(sample.handle);
  if (!origins.some(origin => profile.startsWith(`${origin}/`))) problems.push(`profileURL leaves the platform: ${profile}`);
  for (const foreign of ['https://example.invalid/', 'http://localhost/', 'chrome://extensions/']) {
    if (adapter.matches(new URL(foreign))) problems.push(`matches() accepts ${foreign}`);
  }
  const { media } = adapter;
  if (!media.videoHosts.length) problems.push('media policy allows no video host');
  for (const host of media.videoHosts) {
    if (media.video(`http://${host}/clip.mp4`)) problems.push(`media policy accepts plain HTTP on ${host}`);
    if (media.video(`https://user:secret@${host}/clip.mp4`)) problems.push(`media policy accepts credentials on ${host}`);
    if (media.video(`https://${host}.attacker.invalid/clip.mp4`)) problems.push(`media policy accepts a lookalike of ${host}`);
  }
  if (media.video('https://attacker.invalid/clip.mp4')) problems.push('media policy accepts a foreign video host');
  if (media.image('https://attacker.invalid/a.png')) problems.push('media policy accepts a foreign image host');
  return problems;
}
