import { networkInterfaces } from 'node:os'

// Picks the first non-internal IPv4 address, which is what the panel needs to dial back to
// during pairing (it connects to plugin_ip:plugin_pairing_port after mDNS discovery).
export function getLocalIp(): string {
  const interfaces = networkInterfaces()
  for (const name of Object.keys(interfaces)) {
    for (const addr of interfaces[name] ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return addr.address
      }
    }
  }
  throw new Error('No non-internal IPv4 address found - pass --plugin-ip explicitly.')
}
