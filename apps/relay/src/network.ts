import { isIPv4 } from 'node:net';
import os from 'node:os';

export const LOOPBACK_ADDRESSES: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** Private IPv4 (RFC 1918) or link-local address, accepting IPv4-mapped IPv6 notation. */
export function localIPv4(address = ''): boolean {
  const ip = address.replace(/^::ffff:/, '');
  if (!isIPv4(ip)) return false;
  const [first, second = 0] = ip.split('.').map(Number);
  return (
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

/**
 * Interfaces that phones on the local network can never reach: container bridges, virtual machine host-only
 * networks, the WSL/Hyper-V virtual switch seen from Windows, and VPN tunnels.
 */
const VIRTUAL_INTERFACE =
  /^(?:docker|br-|veth|virbr|vmnet|vboxnet|cni|flannel|podman|lxc|lxd|tailscale|zt|utun|tun|tap|wg)|vEthernet \((?:WSL|Default Switch)/i;

/** Private IPv4 addresses of this machine's external interfaces, without known virtual ones. */
export function hostAddresses(interfaces: ReturnType<typeof os.networkInterfaces> = os.networkInterfaces()): string[] {
  const candidates = Object.entries(interfaces).flatMap(([name, entries]) =>
    (entries ?? [])
      .filter(entry => entry.family === 'IPv4' && !entry.internal && localIPv4(entry.address))
      .map(entry => ({ name, address: entry.address })),
  );
  const physical = candidates.filter(entry => !VIRTUAL_INTERFACE.test(entry.name));
  // When every candidate looks virtual, keep them: a manual setup may rely on one (the LAN probe verifies them).
  return [...new Set((physical.length ? physical : candidates).map(entry => entry.address))];
}
