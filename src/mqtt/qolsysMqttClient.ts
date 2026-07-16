import type { IClientOptions, MqttClient } from 'mqtt'
import type { ConnectionOptions } from 'node:tls'
import type { PkiPaths } from '../pairing/pki.js'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import mqtt from 'mqtt'
import { MQTT_PORT, responseTopic, TOPIC_COMMAND, TOPIC_PANEL_EVENTS } from './protocol.js'

// mqtt.js's tls transport forwards the whole options object straight to node:tls's connect(), so
// standard TLS socket options (not part of mqtt.js's own declared IClientOptions) still work -
// just need the wider type to pass them without a cast.
type MqttTlsOptions = IClientOptions & Pick<ConnectionOptions, 'checkServerIdentity' | 'ciphers' | 'minVersion'>

interface PendingCommand {
  resolve: (value: Record<string, any>) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

// Talks to the panel's local MQTT broker as a paired virtual IQ Remote. Every outgoing command is
// a JSON envelope published to TOPIC_COMMAND and matched to its response (published by the panel
// to our own response_<mac> topic) by requestID - mirrors QolsysController's MQTTCommand /
// QolsysMqttCommandQueue.
export class QolsysMqttClient {
  private client: MqttClient | null = null
  private readonly pending = new Map<string, PendingCommand>()
  private closedPromise: Promise<void> | null = null
  private resolveClosed: (() => void) | null = null

  constructor(
    private readonly panelIp: string,
    private readonly paths: PkiPaths,
    private readonly remoteMacFormatted: string,
    private readonly log: (msg: string) => void = () => {},
    private readonly onPanelEvent: (event: Record<string, any>) => void = () => {},
  ) {}

  // Resolves once the connection drops (network error, panel-initiated close, or an explicit
  // disconnect()) - lets a reconnect loop await a single connection's lifetime.
  waitUntilClosed(): Promise<void> {
    if (!this.closedPromise) throw new Error('Not connected')
    return this.closedPromise
  }

  async connect(): Promise<void> {
    const [key, cert, ca] = await Promise.all([
      readFile(this.paths.key),
      readFile(this.paths.secure),
      readFile(this.paths.qolsysCer),
    ])

    const options: MqttTlsOptions = {
      host: this.panelIp,
      port: MQTT_PORT,
      protocol: 'mqtts',
      key,
      cert,
      ca,
      rejectUnauthorized: true,
      // Connecting by IP, and the panel's own broker cert has no matching SAN - same relaxation
      // QolsysController applies (check_hostname=False) while still requiring the chain to
      // verify against our pinned .qolsys CA.
      checkServerIdentity: () => undefined,
      // The panel's CA cert is signed with sha1WithRSAEncryption, which OpenSSL 3.x's default
      // security level (SECLEVEL=1) rejects outright as "ca md too weak" before the handshake
      // even starts. Same relaxation as QolsysController's set_ciphers("DEFAULT:@SECLEVEL=0").
      ciphers: 'DEFAULT:@SECLEVEL=0',
      clean: true,
      keepalive: 240,
      connectTimeout: 15_000,
      reconnectPeriod: 0,
    }

    this.client = await mqtt.connectAsync(options)
    this.closedPromise = new Promise((resolve) => { this.resolveClosed = resolve })

    this.client.on('message', (topic, payload) => this.handleMessage(topic, payload))
    this.client.on('error', err => this.log(`MQTT error: ${err.message}`))
    this.client.on('close', () => {
      this.rejectPendingCommands(new Error('MQTT client disconnected'))
      this.resolveClosed?.()
    })

    await this.client.subscribeAsync(TOPIC_PANEL_EVENTS)
    await this.client.subscribeAsync(responseTopic(this.remoteMacFormatted))

    this.log(`Connected to panel MQTT broker at ${this.panelIp}:${MQTT_PORT}.`)
  }

  async disconnect(): Promise<void> {
    this.rejectPendingCommands(new Error('MQTT client disconnected'))

    if (this.client) {
      await this.client.endAsync()
      this.client = null
    }
  }

  async sendCommand(eventName: string, extraFields: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<Record<string, any>> {
    if (!this.client) throw new Error('Not connected')

    const requestID = randomUUID()
    const payload = {
      requestID,
      responseTopic: responseTopic(this.remoteMacFormatted),
      eventName,
      remoteMacAddress: this.remoteMacFormatted,
      ...extraFields,
    }

    const result = new Promise<Record<string, any>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestID)
        reject(new Error(`Command "${eventName}" timed out waiting for a response.`))
      }, timeoutMs)
      this.pending.set(requestID, { resolve, reject, timer })
    })

    try {
      await this.client.publishAsync(TOPIC_COMMAND, JSON.stringify(payload))
    }
    catch (error) {
      const pending = this.pending.get(requestID)
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(requestID)
      }
      throw error
    }
    return result
  }

  private rejectPendingCommands(error: Error): void {
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer)
      pending.reject(error)
    }
    this.pending.clear()
  }

  private handleMessage(topic: string, payload: Buffer): void {
    let data: Record<string, any>
    try {
      data = JSON.parse(payload.toString('utf-8'))
    }
    catch {
      this.log(`Ignoring non-JSON payload on ${topic}: ${payload.toString('utf-8').slice(0, 200)}`)
      return
    }

    if (topic === responseTopic(this.remoteMacFormatted)) {
      const requestID = data.requestID
      const pending = requestID ? this.pending.get(requestID) : undefined
      if (pending) {
        clearTimeout(pending.timer)
        this.pending.delete(requestID)
        pending.resolve(data)
      }
      return
    }

    if (topic === TOPIC_PANEL_EVENTS) {
      this.onPanelEvent(data)
    }
  }
}
