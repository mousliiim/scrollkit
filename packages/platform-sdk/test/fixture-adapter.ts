/**
 * A local, fictional platform used to prove that the SDK and the registry work without X. It is not a
 * product integration and is never registered by the extension.
 */
import { createMediaPolicy, type PlatformAdapter } from '../src';

const ORIGIN = 'https://videos.example.test';

export const fixtureAdapter: PlatformAdapter = {
  descriptor: {
    id: 'example',
    name: 'Example Video',
    origins: [ORIGIN],
    capabilities: ['playback', 'navigation', 'comments'],
  },
  media: createMediaPolicy({ videoHosts: ['media.example.test'], imageHosts: ['img.example.test'], videoPath: /\.mp4$/ }),
  matches: url => url.origin === ORIGIN,
  publicationFromURL: url => url.pathname.match(/^\/watch\/([\w-]{1,64})$/)?.[1],
  publicationURL: id => `${ORIGIN}/watch/${encodeURIComponent(id)}`,
  profileURL: handle => `${ORIGIN}/@${encodeURIComponent(handle)}`,
};
