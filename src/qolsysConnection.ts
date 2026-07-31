import type { PkiPaths } from './pairing/pki.js'
import { EventEmitter } from 'node:events'
import { QolsysMqttClient } from './mqtt/qolsysMqttClient.js'
import { initializeSession, sendPingKeepalive } from './mqtt/session.js'
import { armAway as sendArmAway, armNight as sendArmNight, armStay as sendArmStay, disarm as sendDisarm, setVirtualDeviceState as sendSetVirtualDeviceState } from './qolsys/panelCommands.js'
import { isDbChangedEvent, PanelDatabase } from './state/liveUpdate.js'
import { parseFullDbData, type PanelState } from './state/panelState.js'

export interface QolsysConnectionOptions {
  panelIp: string
  pluginIp: string
  paths: PkiPaths
  remoteMacFormatted: string
  remoteClientId: string
  armUserId?: number
  disarmUserId?: number
  log: (msg: string) => void
}

export interface PanelMetadata {
  masterImei: string
  primaryProductType: string
  primarySdkVersion: string
}

const MAX_RECONNECT_DELAY_MS = 300_000
// Matches QolsysController's mqtt_ping default - the panel needs a repeated pingevent to keep
// reporting this remote as "Active", not just the one sent during the initial handshake.
const PING_KEEPALIVE_INTERVAL_MS = 300_000
// The panel fires a burst of dbChanged events (commonly ~15) across several related tables for
// what is conceptually a single transition (e.g. one arm/disarm). Coalescing them into one
// stateChanged emit per burst avoids redundant HomeKit characteristic updates and log spam,
// at the cost of a small (imperceptible for HomeKit) delay.
const STATE_CHANGE_DEBOUNCE_MS = 150

// Owns the panel connection's full lifecycle: connect, run the session-init handshake, keep the
// domain model current from live events, and reconnect with exponential backoff on drop - the
// long-running counterpart to mqtt/cli.ts's one-shot test flow. Emits 'stateChanged' with the
// current PanelState whenever anything changes (initial sync or a live patch).
export class QolsysConnection extends EventEmitter {
  private readonly db = new PanelDatabase()
  private client: QolsysMqttClient | null = null
  private stopped = false
  private reconnectAttempt = 0
  private stateChangeDebounceTimer: NodeJS.Timeout | null = null
  private pingTimer: NodeJS.Timeout | null = null
  private panelMetadata: PanelMetadata = { masterImei: '', primaryProductType: '', primarySdkVersion: '' }

  constructor(private readonly options: QolsysConnectionOptions) {
    super()
  }

  start(): void {
    this.stopped = false
    void this.connectLoop()
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (this.stateChangeDebounceTimer) {
      clearTimeout(this.stateChangeDebounceTimer)
      this.stateChangeDebounceTimer = null
    }
    this.stopPingKeepalive()
    await this.client?.disconnect()
  }

  getState(): PanelState {
    return parseFullDbData(this.db.toFullDbData())
  }

  getPanelMetadata(): PanelMetadata {
    return this.panelMetadata
  }

  async armStay(partitionId: string): Promise<void> {
    await sendArmStay(this.requireClient(), this.options.remoteMacFormatted, partitionId, this.options.armUserId, this.options.log)
  }

  async armAway(partitionId: string): Promise<void> {
    await sendArmAway(this.requireClient(), this.options.remoteMacFormatted, partitionId, this.options.armUserId, this.options.log)
  }

  async armNight(partitionId: string): Promise<void> {
    await sendArmNight(this.requireClient(), this.options.remoteMacFormatted, partitionId, this.options.armUserId, this.options.log)
  }

  async disarm(partitionId: string): Promise<void> {
    const partition = this.getState().partitions.find(p => p.partitionId === partitionId)
    if (!partition) throw new Error(`Unknown partition ${partitionId}`)
    await sendDisarm(this.requireClient(), this.options.remoteMacFormatted, partition, this.options.disarmUserId, this.options.log)
  }

  async setVirtualDeviceOpenClose(deviceId: string, open: boolean): Promise<void> {
    const device = this.getState().virtualDevices.find(d => d.deviceId === deviceId)
    if (!device) throw new Error(`Unknown virtual device ${deviceId}`)
    const func = device.functions.find(f => f.funcName === 'Open/Close')
    if (!func) throw new Error(`Virtual device ${deviceId} has no Open/Close function`)
    await sendSetVirtualDeviceState(this.requireClient(), deviceId, func.funcId, func.funcType, open ? 1 : 0, this.options.log)
  }

  private requireClient(): QolsysMqttClient {
    if (!this.client) throw new Error('Not connected to panel')
    return this.client
  }

  private startPingKeepalive(client: QolsysMqttClient): void {
    this.pingTimer = setInterval(() => {
      sendPingKeepalive(client, this.options.pluginIp, this.options.remoteMacFormatted).catch((err) => {
        this.options.log(`Keepalive pingevent failed: ${(err as Error).message}`)
      })
    }, PING_KEEPALIVE_INTERVAL_MS)
  }

  private stopPingKeepalive(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer)
      this.pingTimer = null
    }
  }

  private scheduleStateChangeEmit(): void {
    if (this.stateChangeDebounceTimer) clearTimeout(this.stateChangeDebounceTimer)
    this.stateChangeDebounceTimer = setTimeout(() => {
      this.stateChangeDebounceTimer = null
      this.emit('stateChanged', this.getState())
    }, STATE_CHANGE_DEBOUNCE_MS)
  }

  private async connectLoop(): Promise<void> {
    while (!this.stopped) {
      try {
        await this.connectOnce()
        this.reconnectAttempt = 0
      }
      catch (err) {
        this.options.log(`Panel connection error: ${(err as Error).message}`)
      }

      if (this.stopped) return

      const delay = Math.min(1000 * 2 ** this.reconnectAttempt, MAX_RECONNECT_DELAY_MS)
      this.reconnectAttempt++
      this.options.log(`Reconnecting to panel in ${Math.round(delay / 1000)}s...`)
      await new Promise(resolve => setTimeout(resolve, delay))
    }
  }

  // Resolves once this connection attempt's session drops (or throws if it never established) -
  // connectLoop awaits it to know when to reconnect.
  private async connectOnce(): Promise<void> {
    const client = new QolsysMqttClient(
      this.options.panelIp,
      this.options.paths,
      this.options.remoteMacFormatted,
      this.options.log,
      (event) => {
        if (isDbChangedEvent(event)) {
          this.db.applyDbChanged(event)
          // Events that arrive before syncdatabase's response are buffered, not applied (see
          // PanelDatabase) - getState() would just report the still-empty baseline, so skip the
          // emit rather than pushing out a misleading empty/incomplete state.
          if (this.db.isReady()) this.scheduleStateChangeEmit()
        }
      },
    )
    this.client = client

    await client.connect()
    const result = await initializeSession(
      client,
      this.options.pluginIp,
      this.options.remoteMacFormatted,
      this.options.remoteClientId,
      this.options.log,
    )
    const tableCount = Array.isArray(result.fullDbData) ? result.fullDbData.length : -1
    this.panelMetadata = {
      masterImei: result.masterImei,
      primaryProductType: result.primaryProductType,
      primarySdkVersion: result.primarySdkVersion,
    }
    this.options.log(`syncdatabase returned fullDbData with ${tableCount} table(s) (master IMEI ${result.masterImei}).`)
    this.db.loadFullDbData(result.fullDbData)
    this.emit('stateChanged', this.getState())

    this.startPingKeepalive(client)
    await client.waitUntilClosed()
    this.stopPingKeepalive()
    this.client = null
  }
}
