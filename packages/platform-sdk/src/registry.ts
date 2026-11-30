import type { PlatformAdapter } from './adapter';
import { isPlatformCapability, type PlatformCapability } from './capabilities';
import { PLATFORM_ID, type PlatformId } from './content';

export interface PlatformRegistry {
  all(): readonly PlatformAdapter[];
  get(id: PlatformId): PlatformAdapter | undefined;
  /** The adapter of a page URL, or undefined for unsupported sites (and anything that is not HTTPS). */
  detect(url: string | URL | undefined): PlatformAdapter | undefined;
  supports(id: PlatformId, capability: PlatformCapability): boolean;
}

/** Problems with an adapter's static description; an empty list means it can be registered. */
export function descriptorProblems(adapter: PlatformAdapter): string[] {
  const { id, name, origins, capabilities } = adapter.descriptor;
  const problems: string[] = [];
  if (!PLATFORM_ID.test(id)) problems.push(`invalid id ${JSON.stringify(id)}`);
  if (!name.trim()) problems.push('empty name');
  if (!origins.length) problems.push('no origin');
  for (const origin of origins) {
    let parsed: URL | undefined;
    try {
      parsed = new URL(origin);
    } catch {
      // Reported below.
    }
    if (parsed?.protocol !== 'https:' || parsed.origin !== origin) problems.push(`invalid origin ${origin}`);
  }
  if (new Set(capabilities).size !== capabilities.length) problems.push('duplicate capability');
  for (const capability of capabilities) {
    if (!isPlatformCapability(capability)) problems.push(`unknown capability ${String(capability)}`);
  }
  return problems;
}

export function createPlatformRegistry(adapters: readonly PlatformAdapter[]): PlatformRegistry {
  const byId = new Map<PlatformId, PlatformAdapter>();
  for (const adapter of adapters) {
    const problems = descriptorProblems(adapter);
    if (problems.length) throw new Error(`Platform ${adapter.descriptor.id}: ${problems.join(', ')}`);
    if (byId.has(adapter.descriptor.id)) throw new Error(`Platform ${adapter.descriptor.id} is registered twice`);
    byId.set(adapter.descriptor.id, adapter);
  }
  const list = [...byId.values()];
  return {
    all: () => list,
    get: id => byId.get(id),
    detect(value) {
      if (!value) return undefined;
      let url: URL;
      try {
        url = typeof value === 'string' ? new URL(value) : value;
      } catch {
        return undefined;
      }
      if (url.protocol !== 'https:') return undefined;
      return list.find(adapter => adapter.descriptor.origins.includes(url.origin) && adapter.matches(url));
    },
    supports: (id, capability) => byId.get(id)?.descriptor.capabilities.includes(capability) === true,
  };
}
