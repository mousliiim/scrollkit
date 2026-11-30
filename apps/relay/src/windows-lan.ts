/**
 * LAN access on Windows and WSL 2.
 *
 * - Windows: an inbound firewall rule for the relay port on the active adapter.
 * - WSL 2 in NAT mode: the same rule plus a `netsh portproxy` from the Windows LAN address to the
 *   WSL address. In mirrored mode WSL shares the host's interfaces and needs no forwarding.
 *
 * Configuration runs `windows-lan.ps1` once in an elevated PowerShell (the user approves the UAC prompt).
 */
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { isIPv4 } from 'node:net';
import os from 'node:os';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

const encode = (command: string) => Buffer.from(command, 'utf16le').toString('base64');
const powershellArgs = (command: string) => ['-NoProfile', '-NonInteractive', '-EncodedCommand', encode(command)];

export interface WindowsRoute {
  /** True when the relay runs inside WSL 2. */
  wsl: boolean;
  /** Windows LAN IPv4 address phones should use. */
  windows?: string;
  /** WSL guest IPv4 address the Windows port forwards to (NAT mode only). */
  guest?: string | undefined;
  /** The firewall rule already matches this address and port. */
  firewallReady?: boolean;
}

interface WindowsNetwork {
  addresses: string[];
  binding: string;
}

function readWindowsNetwork(wsl: boolean, port: number): WindowsNetwork | undefined {
  const command = `
      $ProgressPreference = 'SilentlyContinue'
      $adapters = Get-NetIPConfiguration | Where-Object {
        $_.NetAdapter.Status -eq 'Up' -and $_.NetAdapter.HardwareInterface
      } | Sort-Object @{Expression = { !$_.IPv4DefaultGateway }}, { $_.NetIPv4Interface.InterfaceMetric }
      $rule = Get-NetFirewallRule -Name '${wsl ? 'ScrollKitRemoteWSL' : 'ScrollKitRemoteWindows'}${port === 4781 ? '' : `-${port}`}' -PolicyStore ActiveStore -ErrorAction SilentlyContinue
      $ready = $rule.Enabled -eq 'True' -and $rule.Profile -eq 'Any' -and $rule.Action -eq 'Allow' -and $rule.Direction -eq 'Inbound'
      @{
        addresses = @($adapters | ForEach-Object { $_.IPv4Address.IPAddress })
        binding = if ($ready) { $rule.Description } else { '' }
      } | ConvertTo-Json -Compress
    `;
  try {
    const parsed: unknown = JSON.parse(
      execFileSync('powershell.exe', powershellArgs(command), {
        encoding: 'utf8',
        timeout: 10000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    );
    if (!parsed || typeof parsed !== 'object') return undefined;
    const addresses = 'addresses' in parsed && Array.isArray(parsed.addresses) ? parsed.addresses : [];
    const binding = 'binding' in parsed && typeof parsed.binding === 'string' ? parsed.binding : '';
    return { addresses: addresses.filter((address): address is string => typeof address === 'string'), binding };
  } catch {
    return undefined;
  }
}

/** Detects the Windows route for LAN access, or null when the host is neither Windows nor WSL 2 NAT. */
export function windowsLan(isLocal: (address: string | undefined) => boolean, port: number): WindowsRoute | null {
  const wsl = process.platform === 'linux' && os.release().toLowerCase().includes('wsl2');
  if (!wsl && process.platform !== 'win32') return null;
  if (wsl) {
    const mode = spawnSync('wslinfo', ['--networking-mode'], { encoding: 'utf8', timeout: 2000 }).stdout?.trim();
    if (mode === 'none') return { wsl };
    if (mode && !['nat', 'virtioproxy', 'consomme'].includes(mode)) return null;
  }

  const config = readWindowsNetwork(wsl, port);
  if (!config) return { wsl };
  const windows = config.addresses.find(isLocal);
  if (!windows) return { wsl };
  const firewallReady = config.binding === `ScrollKit ${wsl ? 'WSL' : 'Windows'} ${windows}/${port}`;
  if (!wsl) return { windows, wsl, firewallReady };

  const route = spawnSync('ip', ['-4', 'route', 'get', windows], { encoding: 'utf8', timeout: 2000 }).stdout;
  const source = route?.match(/\bsrc\s+(\S+)/)?.[1];
  const guest = isLocal(source) ? source : os.networkInterfaces().eth0?.find(entry => isLocal(entry.address))?.address;
  return { windows, guest, wsl, firewallReady };
}

const SCRIPT = new URL('windows-lan.ps1', import.meta.url);

/** Runs the elevated configuration script; throws a user-facing message on failure. */
export async function configureWindowsLan(route: WindowsRoute, port: number, { refreshProxy = false } = {}): Promise<void> {
  if (
    !route.windows ||
    !isIPv4(route.windows) ||
    (route.wsl && !isIPv4(route.guest ?? '')) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new Error('Adresse réseau Windows ou IPv4 WSL introuvable.');
  }
  const script = readFileSync(SCRIPT, 'utf8');
  const command = `& { ${script} } -LanAddress '${route.windows}' -WslAddress '${route.guest ?? ''}' -Port ${port} -ResultPath $resultPath${refreshProxy ? ' -RefreshProxy' : ''}`;
  try {
    await execFileAsync(
      'powershell.exe',
      powershellArgs(`
    $ErrorActionPreference = 'Stop'
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    $result = [System.IO.Path]::GetTempFileName()
    try {
      $command = '$resultPath = ''' + $result.Replace("'", "''") + "'" + [Environment]::NewLine + @'
${command}
'@
      $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
      $config = Start-Process -FilePath "$PSHOME\\powershell.exe" -Verb RunAs -Wait -PassThru -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
      if ($config.ExitCode -ne 0) {
        [Console]::Out.Write([IO.File]::ReadAllText($result))
        exit $config.ExitCode
      }
    } finally {
      Remove-Item -LiteralPath $result -ErrorAction SilentlyContinue
    }
    `),
    );
  } catch (error) {
    const output =
      error && typeof error === 'object' && 'stdout' in error && typeof error.stdout === 'string' ? error.stdout.trim() : '';
    if (output) throw new Error(output);
    throw new Error('La configuration Windows a échoué. Vérifie que tu as accepté la demande administrateur.');
  }
}
