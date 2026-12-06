'use strict';
// Networking: local/public IP, automatic router port forwarding (UPnP), Windows Firewall
// rules and an external "is my server reachable" check.
const os = require('os');
const dgram = require('dgram');
const { execFile } = require('child_process');
const http = require('./http');

const isWin = process.platform === 'win32';
const VIRTUAL_IF = /(vEthernet|VirtualBox|VMware|Hyper-V|WSL|Loopback|docker|vbox|virbr|br-|veth|ZeroTier|Npcap)/i;

/** LAN IPv4 addresses, most likely "real" adapter first. */
function localAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal || a.address.startsWith('169.254.')) continue;
      out.push({ name, address: a.address, virtual: VIRTUAL_IF.test(name) });
    }
  }
  const score = (x) => (x.virtual ? 10 : 0) + (x.address.startsWith('192.168.') ? 0 : x.address.startsWith('10.') ? 1 : 2);
  return out.sort((a, b) => score(a) - score(b));
}

async function publicIp() {
  for (const url of ['https://api.ipify.org', 'https://ifconfig.co/ip', 'https://icanhazip.com']) {
    try {
      const ip = (await http.getText(url, { timeout: 8000 })).trim();
      if (/^[\d.]+$/.test(ip) || /^[0-9a-f:]+$/i.test(ip)) return ip;
    } catch { /* try next */ }
  }
  return null;
}

/** Ask an outside service whether the given TCP port is reachable from the internet. */
async function checkPort(port) {
  try {
    const data = await http.getJson(`https://ifconfig.co/port/${Number(port)}`, { headers: { Accept: 'application/json' }, timeout: 15000 });
    return { reachable: !!data.reachable, ip: data.ip, checked: true };
  } catch (e) {
    return { reachable: false, checked: false, error: e.message };
  }
}

// ------------------------------------------------------------------ UPnP
const SSDP_ADDR = '239.255.255.250';
const SSDP_PORT = 1900;
const SEARCH_TARGETS = [
  'urn:schemas-upnp-org:device:InternetGatewayDevice:1',
  'urn:schemas-upnp-org:device:InternetGatewayDevice:2',
  'urn:schemas-upnp-org:service:WANIPConnection:1',
  'urn:schemas-upnp-org:service:WANPPPConnection:1',
];

function ssdpDiscover(timeoutMs = 3000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map();
    sock.on('message', (msg, rinfo) => {
      const m = msg.toString().match(/^location:\s*(.+)$/im);
      if (m && !found.has(m[1].trim())) found.set(m[1].trim(), rinfo.address);
    });
    sock.on('error', () => { try { sock.close(); } catch { /* */ } resolve([]); });
    sock.bind(0, () => {
      for (const st of SEARCH_TARGETS) {
        const req = Buffer.from(`M-SEARCH * HTTP/1.1\r\nHOST: ${SSDP_ADDR}:${SSDP_PORT}\r\nMAN: "ssdp:discover"\r\nMX: 2\r\nST: ${st}\r\n\r\n`);
        sock.send(req, SSDP_PORT, SSDP_ADDR);
      }
      setTimeout(() => {
        try { sock.close(); } catch { /* */ }
        resolve([...found].map(([location, gateway]) => ({ location, gateway })));
      }, timeoutMs);
    });
  });
}

/** Find the local address this PC uses to reach the router. */
function localAddressFor(gateway) {
  return new Promise((resolve) => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => resolve(null));
    s.connect(SSDP_PORT, gateway, () => {
      const { address } = s.address();
      s.close();
      resolve(address);
    });
  });
}

function tag(xml, name) {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${name}>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'i'));
  return m ? m[1].trim() : null;
}

async function findGateway() {
  const devices = await ssdpDiscover();
  for (const { location, gateway } of devices) {
    try {
      const xml = await http.getText(location, { timeout: 5000 });
      const services = xml.match(/<service>[\s\S]*?<\/service>/gi) || [];
      for (const s of services) {
        const type = tag(s, 'serviceType') || '';
        if (!/WAN(IP|PPP)Connection/.test(type)) continue;
        const base = tag(xml, 'URLBase') || location;
        const controlUrl = new URL(tag(s, 'controlURL'), base).toString();
        const localIp = await localAddressFor(gateway);
        return { serviceType: type, controlUrl, gateway, localIp };
      }
    } catch { /* try next device */ }
  }
  return null;
}

async function soap(gw, action, args = {}) {
  const body = `<?xml version="1.0"?>\r\n<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body>` +
    `<u:${action} xmlns:u="${gw.serviceType}">` +
    Object.entries(args).map(([k, v]) => `<${k}>${String(v).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]))}</${k}>`).join('') +
    `</u:${action}></s:Body></s:Envelope>`;
  const res = await fetch(gw.controlUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml; charset="utf-8"', SOAPAction: `"${gw.serviceType}#${action}"` },
    body,
    signal: AbortSignal.timeout(8000),
  });
  const text = await res.text();
  if (!res.ok) {
    const code = tag(text, 'errorCode');
    const desc = tag(text, 'errorDescription');
    const err = new Error(`Router refused ${action}${code ? ` (UPnP error ${code}${desc ? `: ${desc}` : ''})` : ` (HTTP ${res.status})`}`);
    err.upnpCode = code;
    throw err;
  }
  return text;
}

let gatewayCache = null;
async function gatewayOrThrow() {
  if (!gatewayCache) gatewayCache = await findGateway();
  if (!gatewayCache) throw new Error('No UPnP router found. Enable UPnP on your router, or forward the port manually.');
  return gatewayCache;
}

async function upnpMap(port, description = 'Minecraft Server') {
  const gw = await gatewayOrThrow();
  const args = (lease) => ({
    NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP', NewInternalPort: port,
    NewInternalClient: gw.localIp, NewEnabled: 1, NewPortMappingDescription: description, NewLeaseDuration: lease,
  });
  try {
    await soap(gw, 'AddPortMapping', args(0));
  } catch (e) {
    // Some routers only accept timed leases.
    await soap(gw, 'AddPortMapping', args(86400));
  }
  let externalIp = null;
  try { externalIp = tag(await soap(gw, 'GetExternalIPAddress'), 'NewExternalIPAddress'); } catch { /* optional */ }
  return { ok: true, localIp: gw.localIp, externalIp, gateway: gw.gateway };
}

async function upnpUnmap(port) {
  const gw = await gatewayOrThrow();
  await soap(gw, 'DeletePortMapping', { NewRemoteHost: '', NewExternalPort: port, NewProtocol: 'TCP' });
  return { ok: true };
}

/** True if the router's public address is a private/CGNAT range (port forwarding won't work). */
function isCgnat(ip) {
  if (!ip) return false;
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

// ------------------------------------------------------------------ Windows Firewall
function ruleName(port) { return `MC Server Launcher (TCP ${port})`; }

function firewallRuleExists(port) {
  if (!isWin) return Promise.resolve(true);
  return new Promise((resolve) => {
    const ps = `if (Get-NetFirewallRule -DisplayName '${ruleName(Number(port))}' -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`;
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true },
      (err) => resolve(!err));
  });
}

/** Adds an inbound allow rule. Shows one Windows admin (UAC) prompt. */
function addFirewallRule(port) {
  if (!isWin) return Promise.resolve({ ok: true });
  const p = Number(port);
  const netshArgs = `advfirewall firewall add rule name="${ruleName(p)}" dir=in action=allow protocol=TCP localport=${p}`;
  const ps = `Start-Process -FilePath netsh -ArgumentList '${netshArgs.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait`;
  return new Promise((resolve) => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true }, async () => {
      const ok = await firewallRuleExists(p);
      resolve(ok ? { ok: true } : { ok: false, error: 'The firewall rule was not added (admin prompt declined?).' });
    });
  });
}

module.exports = { localAddresses, publicIp, checkPort, upnpMap, upnpUnmap, isCgnat, firewallRuleExists, addFirewallRule };
