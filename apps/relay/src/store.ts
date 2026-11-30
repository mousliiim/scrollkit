/**
 * The relay's small persistent state: hashes of the desktop keys (extensions allowed to drive the relay) and the
 * screens a person chose to remember. Only SHA-256 hashes of secrets are written, in a JSON file readable by the
 * current user only (mode 0600), in the user's configuration folder. Nothing else is persisted: sessions, media and
 * caches live in memory and disappear when the relay stops.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface StoredDevice {
  id: string;
  role: 'screen';
  number: number;
  name: string;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
}

export interface RelayState {
  version: 1;
  desktopKeys: { hash: string; createdAt: number }[];
  devices: StoredDevice[];
}

export interface RelayStore {
  /** Where the state lives ('' for memory). */
  readonly location: string;
  read(): RelayState;
  write(state: RelayState): void;
}

const EMPTY: RelayState = { version: 1, desktopKeys: [], devices: [] };
const HASH = /^[a-f0-9]{64}$/;

function sanitize(value: unknown): RelayState {
  if (!value || typeof value !== 'object') return structuredClone(EMPTY);
  const input = value as { desktopKeys?: unknown; devices?: unknown };
  const keys = Array.isArray(input.desktopKeys) ? input.desktopKeys : [];
  const devices = Array.isArray(input.devices) ? input.devices : [];
  return {
    version: 1,
    desktopKeys: keys
      .filter(
        (key): key is { hash: string; createdAt: number } =>
          typeof key?.hash === 'string' && HASH.test(key.hash) && Number.isSafeInteger(key.createdAt),
      )
      .slice(0, 8),
    devices: devices
      .filter(
        (device): device is StoredDevice =>
          typeof device?.id === 'string' &&
          /^[\w-]{8,32}$/.test(device.id) &&
          device.role === 'screen' &&
          typeof device.tokenHash === 'string' &&
          HASH.test(device.tokenHash) &&
          Number.isSafeInteger(device.number) &&
          typeof device.name === 'string' &&
          device.name.length <= 40 &&
          Number.isSafeInteger(device.createdAt) &&
          Number.isSafeInteger(device.expiresAt),
      )
      .slice(0, 16),
  };
}

export function memoryStore(initial: RelayState = EMPTY): RelayStore {
  let state = structuredClone(initial);
  return {
    location: '',
    read: () => structuredClone(state),
    write(next) {
      state = structuredClone(next);
    },
  };
}

/** Default folder: %APPDATA%\ScrollKit, ~/Library/Application Support/ScrollKit or $XDG_CONFIG_HOME/scrollkit. */
export function defaultStateFile(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (env.SCROLLKIT_RELAY_STATE) return env.SCROLLKIT_RELAY_STATE;
  const home = os.homedir();
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'ScrollKit', 'relay.json');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'ScrollKit', 'relay.json');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'scrollkit', 'relay.json');
}

export function fileStore(file: string): RelayStore {
  return {
    location: file,
    read() {
      try {
        return existsSync(file) ? sanitize(JSON.parse(readFileSync(file, 'utf8'))) : structuredClone(EMPTY);
      } catch {
        return structuredClone(EMPTY);
      }
    },
    write(state) {
      mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const temporary = `${file}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(sanitize(state), null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, file);
      try {
        chmodSync(file, 0o600);
      } catch {
        // Windows ignores POSIX modes; the file is in the user's own profile folder.
      }
    },
  };
}
