/**
 * `node remote/server.mjs [--lan] [--configure-lan] [--lang en|fr] [--no-persist] [--forget-devices]
 *                         [--tls-cert cert.pem --tls-key key.pem]`
 *
 * Starts the relay on port 4781. With `--lan`, phones and screens on the local network can connect;
 * on Windows and WSL 2 the firewall (and NAT forwarding) is configured and verified first.
 * The relay keeps desktop keys and remembered screens in the user's configuration folder (hashes only);
 * `--no-persist` keeps everything in memory, `--forget-devices` clears that file before starting.
 * With a certificate the person's devices already trust, `--tls-cert`/`--tls-key` serve the local network over
 * HTTPS on port 4782; plain HTTP then stays on loopback (port 4781) for the extension only.
 */
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import { release } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { normalizeLanguage, translate } from '@scrollkit/i18n';
import { RELAY_INSTANCE_HEADER, REMOTE_PORT } from '@scrollkit/protocol';
import { hostAddresses, localIPv4 } from './network';
import { runningRelay } from './running';
import { createRemoteServer, type RemoteServer } from './server';
import { defaultStateFile, fileStore, memoryStore } from './store';
import { configureWindowsLan, type WindowsRoute, windowsLan } from './windows-lan';

const argv = process.argv.slice(2);
const languageFlag = argv.indexOf('--lang');
const cliLanguage = normalizeLanguage(
  (languageFlag >= 0 && argv[languageFlag + 1]) || Intl.DateTimeFormat().resolvedOptions().locale,
);
const cli = (message: string) => translate(message, undefined, cliLanguage);
const ALREADY_RUNNING =
  'Un relais ScrollKit tourne déjà sur cet ordinateur (dans une autre fenêtre ou dans WSL). Utilise-le, ou ferme-le avant d’en lancer un nouveau.';

const SECURE_PORT = 4782;
const option = (name: string) => {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
};

/**
 * True when this relay instance answers on `url` (the address phones will use). HTTPS probes keep full certificate
 * validation: a certificate that is not valid for this address fails, as it would on the phone.
 */
function probe(url: string, instance: string): Promise<boolean> {
  return new Promise(resolve => {
    const get = url.startsWith('https:') ? https.get : http.get;
    const request = get(new URL('api/status', url), { agent: false, signal: AbortSignal.timeout(1200) }, response => {
      response.resume();
      resolve(response.statusCode === 200 && response.headers[RELAY_INSTANCE_HEADER.toLowerCase()] === instance);
    });
    request.once('error', () => resolve(false));
  });
}

async function readyOnLan(remote: RemoteServer, route: WindowsRoute | null, force: boolean, lanPort: number): Promise<string[]> {
  const { urls } = remote.info();
  const [first] = urls;
  if (!first) throw new Error('Aucune adresse IPv4 locale détectée. Connecte l’ordinateur au réseau et relance ScrollKit.');
  if (route) {
    const available = await probe(first, remote.instance);
    if (available && route.firewallReady && !force) return urls;
    console.log(cli('Configuration de l’accès réseau Windows pour ScrollKit…'));
    await configureWindowsLan(route, lanPort, { refreshProxy: !available });
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await probe(first, remote.instance)) return urls;
      await delay(250);
    }
    throw new Error('Le relais ne répond pas sur l’adresse réseau Windows. Vérifie le pare-feu et relance ScrollKit.');
  }
  const reachable = await Promise.all(urls.map(url => probe(url, remote.instance)));
  const verified = urls.filter((_, index) => reachable[index]);
  if (!verified.length) throw new Error('Le relais ne répond sur aucune adresse du réseau local.');
  return verified;
}

async function start(): Promise<void> {
  const lan = argv.includes('--lan');
  const force = argv.includes('--configure-lan');
  if (force && !lan) throw new Error('Utilise --configure-lan avec --lan.');
  if (await runningRelay(REMOTE_PORT)) throw new Error(ALREADY_RUNNING);
  const certFile = option('--tls-cert');
  const keyFile = option('--tls-key');
  if (Boolean(certFile) !== Boolean(keyFile)) throw new Error('Utilise --tls-cert et --tls-key ensemble.');
  const tls = certFile && keyFile ? { cert: readFileSync(certFile), key: readFileSync(keyFile) } : undefined;
  const lanPort = tls ? SECURE_PORT : REMOTE_PORT;
  const route = lan ? windowsLan(localIPv4, lanPort) : null;
  const store = argv.includes('--no-persist') ? memoryStore() : fileStore(defaultStateFile());
  if (argv.includes('--forget-devices')) store.write({ version: 1, desktopKeys: [], devices: [] });
  const wslMode = route?.wsl
    ? (spawnSync('wslinfo', ['--networking-mode'], { encoding: 'utf8', timeout: 2000 }).stdout?.trim() ?? '')
    : '';
  const remote = createRemoteServer({
    lan,
    allowedAddresses: route ? () => (route.windows ? [route.windows] : []) : hostAddresses,
    launcher: process.env.SCROLLKIT_LAUNCHER === '1',
    folder: (process.env.SCROLLKIT_FOLDER ?? '').slice(0, 400),
    store,
    ...(tls && { tls }),
    onApprovalCode(approval) {
      console.log('');
      console.log(cli('Une extension ScrollKit demande à utiliser ce relais.'));
      console.log(`${cli('Code d’approbation')}  ${approval}`);
      console.log(cli('Saisis ce code dans la fenêtre ScrollKit de Chrome pour l’autoriser (valable 5 minutes).'));
      console.log('');
    },
    environment: () => ({
      wsl: Boolean(route?.wsl) || /microsoft/i.test(release()),
      ...(wslMode && { wslMode }),
      ...(route?.windows && { windowsAddress: route.windows }),
      ...(route?.firewallReady !== undefined && { firewallReady: route.firewallReady }),
    }),
  });
  // With TLS, plain HTTP never leaves this computer.
  await once(remote.server.listen(REMOTE_PORT, lan && !tls ? '0.0.0.0' : '127.0.0.1'), 'listening');
  if (remote.secureServer) await once(remote.secureServer.listen(SECURE_PORT, lan ? '0.0.0.0' : '127.0.0.1'), 'listening');
  const { code } = remote.info();
  console.log('ScrollKit Remote');
  console.log(`${cli('Computer')}  http://127.0.0.1:${REMOTE_PORT}/`);
  console.log(`Code  ${code}`);
  if (!lan) {
    console.log(cli('Add --lan to allow phones on your local network.'));
    return;
  }
  console.log(cli('Vérification de l’accès depuis le réseau local…'));
  try {
    const verified = await readyOnLan(remote, route, force, lanPort);
    remote.setLan('ready', verified);
    for (const url of verified) {
      console.log(`${cli('Phone')}  ${url}`);
      console.log(`${cli('Screen')}  ${url}screen`);
    }
  } catch (error) {
    const message = cli(error instanceof Error ? error.message : String(error));
    remote.setLan('unavailable', [], message);
    console.error(`${cli('Accès réseau local indisponible.')} ${message}`);
    console.error(
      cli('Cet ordinateur reste utilisable seul. Ferme cette fenêtre et relance ScrollKit après avoir corrigé le problème.'),
    );
  }
}

start().catch((error: unknown) => {
  const message =
    error instanceof Error && 'code' in error && error.code === 'EADDRINUSE'
      ? cli('Port 4781 is already in use. Another ScrollKit relay may be running.')
      : cli(error instanceof Error ? error.message : String(error));
  // A relay that is already running is not a failure for the person: theirs keeps working.
  if (error instanceof Error && error.message === ALREADY_RUNNING) {
    console.log(`ScrollKit Remote · ${message}`);
    process.exitCode = 3;
    return;
  }
  console.error(`ScrollKit Remote · ${message}`);
  process.exitCode = 1;
});
