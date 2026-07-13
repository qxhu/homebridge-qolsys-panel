import type { Server, TLSSocket } from 'node:tls'
import type { PkiPaths } from './pki.js'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:tls'
import Bonjour from 'bonjour-service'
import { formatMac } from './pki.js'
import { SocketReader } from './streamReader.js'

export interface PairingResult {
  panelMac: string
  panelIp: string
}

// Wire framing from QolsysController's pairing_server.py: raw text MAC exchange followed by two
// PEM blocks (signed client cert, then the panel's CA cert), each preceded by arbitrary noise
// and a literal "sent" sentinel with no length prefix or delimiter of its own.
const START_TOKEN = Buffer.from('-----BEGIN CERTIFICATE-----\n')
const END_TOKEN = Buffer.from('-----END CERTIFICATE-----\n')

export class PairingServer {
  private server: Server | null = null
  private bonjour: Bonjour | null = null
  private port = 0
  private readonly resultPromise: Promise<PairingResult>
  private resolveResult!: (r: PairingResult) => void
  private rejectResult!: (e: Error) => void

  constructor(
    private readonly pluginIp: string,
    private readonly randomMacId: string,
    private readonly paths: PkiPaths,
    private readonly log: (msg: string) => void = () => {},
  ) {
    this.resultPromise = new Promise((resolve, reject) => {
      this.resolveResult = resolve
      this.rejectResult = reject
    })
  }

  async start(): Promise<void> {
    const [cert, key] = await Promise.all([readFile(this.paths.cer), readFile(this.paths.key)])

    this.port = 50000 + Math.floor(Math.random() * 5000)

    await new Promise<void>((resolve, reject) => {
      this.server = createServer({ cert, key }, socket => this.handleConnection(socket))
      this.server.once('error', reject)
      this.server.listen(this.port, this.pluginIp, () => resolve())
    })

    this.bonjour = new Bonjour()
    this.bonjour.publish({
      name: 'NsdPairService',
      type: 'http',
      protocol: 'tcp',
      port: this.port,
      // bonjour-service uses `host` verbatim as both the SRV record's target and the A record's
      // owner name - a bare IP with no ".local" suffix doesn't round-trip through a standards-
      // compliant resolver (which normalizes/expects names within the .local domain before
      // re-querying for the A record), causing NXDOMAIN on resolve even though the PTR announce
      // itself is received fine. A synthetic .local name sidesteps that ambiguity entirely.
      host: `qolsys-pairing-${this.randomMacId}.local`,
      // Skip RFC 6762 probe-before-announce: this is a short-lived, one-off pairing session (a
      // fresh identity per attempt), so name-collision safety isn't meaningful here, and the
      // probe/response round trip is one more thing that can silently stall the announce (e.g.
      // a stale cached record from a killed-without-cleanup earlier attempt answering the probe).
      probe: false,
    })

    this.log(`Pairing server listening on ${this.pluginIp}:${this.port} - on the panel, go to Settings > Advanced Settings > Installation > Devices > Wi-Fi Devices > IQ Remote Devices, and pair now.`)
  }

  // Resolves when the panel completes the handshake; rejects on timeout or on `signal` aborting
  // (e.g. the CLI's Ctrl+C handler, or a "cancel" click from the future homebridge-ui pairing
  // page). Always clears its own timer/listener so an early exit doesn't leave a dangling
  // setTimeout keeping the process alive.
  waitForPairing(timeoutMs = 5 * 60 * 1000, signal?: AbortSignal): Promise<PairingResult> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
      }

      const timer = setTimeout(() => {
        cleanup()
        reject(new Error('Timed out waiting for the panel to pair.'))
      }, timeoutMs)

      const onAbort = () => {
        cleanup()
        reject(new Error('Pairing cancelled.'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      this.resultPromise.then(
        (result) => {
          cleanup()
          resolve(result)
        },
        (err) => {
          cleanup()
          reject(err)
        },
      )
    })
  }

  async stop(): Promise<void> {
    this.bonjour?.unpublishAll()
    this.bonjour?.destroy()
    this.bonjour = null

    if (this.server) {
      const server = this.server
      this.server = null
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }

  private async handleConnection(socket: TLSSocket): Promise<void> {
    const reader = new SocketReader(socket)

    try {
      const macChunk = await reader.readChunk()
      const panelMac = macChunk.toString('utf-8').replace(/[^\x20-\x7E]/g, '')
      const panelIp = socket.remoteAddress ?? ''
      this.log(`Panel connected from ${panelIp}, MAC ${panelMac}`)

      const response = Buffer.concat([Buffer.from([0x00, 0x11]), Buffer.from(formatMac(this.randomMacId))])
      socket.write(response)

      const csrContent = await readFile(this.paths.csr)
      socket.write(csrContent)
      socket.write('sent')

      await reader.readUntil(START_TOKEN)
      const secureBody = await reader.readUntil(END_TOKEN)
      await writeFile(this.paths.secure, Buffer.concat([START_TOKEN, secureBody]))
      this.log('Received signed client certificate from panel.')

      await reader.readUntil(START_TOKEN)
      const qolsysBody = await reader.readUntil(END_TOKEN)
      await writeFile(this.paths.qolsysCer, Buffer.concat([START_TOKEN, qolsysBody]))
      this.log('Received Qolsys CA certificate from panel.')

      this.resolveResult({ panelMac, panelIp })
    }
    catch (err) {
      this.rejectResult(err as Error)
    }
    finally {
      socket.end()
    }
  }
}
