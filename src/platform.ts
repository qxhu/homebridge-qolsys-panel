import type { API, DynamicPlatformPlugin, Logging, PlatformAccessory, PlatformConfig } from 'homebridge'
import type { QolsysPlatformConfig } from './settings.js'
import type { PanelState, Partition, VirtualDevice, Zone } from './state/panelState.js'
import { readdirSync } from 'node:fs'
import { APIEvent } from 'homebridge'
import { GarageDoorAccessory, hasOpenCloseFunction } from './homekit/garageDoorAccessory.js'
import { SecuritySystemAccessory } from './homekit/securitySystemAccessory.js'
import { SensorAccessory } from './homekit/sensorAccessory.js'
import { classifySensor } from './homekit/sensorClassification.js'
import { getLocalIp } from './pairing/network.js'
import { formatMac, pkiPaths } from './pairing/pki.js'
import { QolsysConnection } from './qolsysConnection.js'
import { PLATFORM_NAME, PLUGIN_NAME, getVersion } from './settings.js'

export class QolsysPlatform implements DynamicPlatformPlugin {
  private readonly cachedAccessories = new Map<string, PlatformAccessory>()
  private readonly securitySystems = new Map<string, SecuritySystemAccessory>()
  private readonly sensors = new Map<string, SensorAccessory>()
  private readonly garageDoors = new Map<string, GarageDoorAccessory>()
  private connection: QolsysConnection | null = null
  private prunedStaleAccessories = false

  constructor(
    private readonly log: Logging,
    private readonly config: PlatformConfig,
    private readonly api: API,
  ) {
    api.on(APIEvent.DID_FINISH_LAUNCHING, () => this.start())
    // Send a clean MQTT disconnect on shutdown rather than just dropping the TCP connection - an
    // ungracefully-dropped session may take the panel a while to notice, and reconnecting before
    // it does risks a degraded/conflicting session for that identity.
    api.on(APIEvent.SHUTDOWN, () => { void this.connection?.stop() })
  }

  configureAccessory(accessory: PlatformAccessory): void {
    this.cachedAccessories.set(accessory.UUID, accessory)
  }

  private start(): void {
    const config = this.config as QolsysPlatformConfig
    if (!config.panelIp || !config.pkiDir) {
      this.log.error('"panelIp" and "pkiDir" are required in config.json for this platform.')
      return
    }

    const identity = config.identity ?? this.findPairedIdentity(config.pkiDir)
    if (!identity) {
      this.log.error(`No paired identity found under ${config.pkiDir}. Run the pairing tool first ("npm run pair" in the plugin directory, or the equivalent setup flow).`)
      return
    }

    const paths = pkiPaths(config.pkiDir, identity)
    const remoteMacFormatted = formatMac(identity)
    const pluginIp = config.pluginIp ?? getLocalIp()

    this.log.info(`Connecting to panel at ${config.panelIp} as ${remoteMacFormatted} (plugin IP ${pluginIp})...`)

    this.connection = new QolsysConnection({
      panelIp: config.panelIp,
      pluginIp,
      paths,
      remoteMacFormatted,
      remoteClientId: PLUGIN_NAME,
      armUserId: config.armUserId,
      disarmUserId: config.disarmUserId,
      log: msg => this.log.info(msg),
    })

    this.connection.on('stateChanged', (state: PanelState) => {
      const statuses = state.partitions.map(p => `${p.partitionId}:${p.systemStatus}/${p.alarmState}`).join(', ')
      this.log.info(`State update: ${state.partitions.length} partition(s) [${statuses}], ${state.zones.length} zone(s).`)
      this.syncAccessories(state)
    })
    this.connection.start()
  }

  private findPairedIdentity(pkiDir: string): string | undefined {
    try {
      const entries = readdirSync(pkiDir, { withFileTypes: true }).filter(e => e.isDirectory())
      if (entries.length === 1) return entries[0].name
      if (entries.length > 1) {
        this.log.warn(`Multiple paired identities under ${pkiDir} - set "identity" in config.json explicitly: ${entries.map(e => e.name).join(', ')}`)
      }
    }
    catch {
      // pkiDir doesn't exist yet - caller logs the "run pairing first" error.
    }
    return undefined
  }

  private syncAccessories(state: PanelState): void {
    for (const partition of state.partitions) {
      this.upsertSecuritySystem(partition)
    }
    for (const zone of state.zones) {
      if (classifySensor(zone.sensorType)) this.upsertSensor(zone)
    }
    for (const device of state.virtualDevices) {
      if (hasOpenCloseFunction(device)) this.upsertGarageDoor(device)
    }

    // A sync reporting zero partitions is a degenerate/incomplete result (every real panel has
    // at least one) - never treat it as grounds to prune previously-known accessories, since
    // that's a destructive action we should only take on a result we trust.
    if (state.partitions.length === 0) {
      if (this.cachedAccessories.size > 0 || this.securitySystems.size > 0) {
        this.log.warn(`Synced state reported 0 partitions - skipping accessory cleanup this cycle (not trusting an empty sync).`)
      }
      return
    }

    if (!this.prunedStaleAccessories) {
      this.prunedStaleAccessories = true
      if (this.cachedAccessories.size > 0) {
        const stale = [...this.cachedAccessories.values()]
        this.log.info(`Removing ${stale.length} cached accessor${stale.length === 1 ? 'y' : 'ies'} no longer reported by the panel.`)
        this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, stale)
        this.cachedAccessories.clear()
      }
    }
  }

  private upsertSecuritySystem(partition: Partition): void {
    const uuid = this.api.hap.uuid.generate(`qolsys-partition-${partition.partitionId}`)
    let wrapper = this.securitySystems.get(uuid)
    if (!wrapper) {
      const accessory = this.getOrCreateAccessory(uuid, partition.name || 'Security System')
      this.setAccessoryInformation(accessory, 'Security System', `partition-${partition.partitionId}`)
      wrapper = new SecuritySystemAccessory(this.api, accessory, this.connection!, partition.partitionId, msg => this.log.info(msg))
      this.securitySystems.set(uuid, wrapper)
    }
    wrapper.update(partition)
  }

  private upsertSensor(zone: Zone): void {
    const uuid = this.api.hap.uuid.generate(`qolsys-zone-${zone.zoneId}`)
    let wrapper = this.sensors.get(uuid)
    if (!wrapper) {
      const accessory = this.getOrCreateAccessory(uuid, zone.name)
      this.setAccessoryInformation(accessory, 'Zone Sensor', `zone-${zone.zoneId}`)
      wrapper = new SensorAccessory(this.api, accessory, zone)
      this.sensors.set(uuid, wrapper)
    }
    wrapper.update(zone)
  }

  private upsertGarageDoor(device: VirtualDevice): void {
    const uuid = this.api.hap.uuid.generate(`qolsys-virtual-device-${device.deviceId}`)
    let wrapper = this.garageDoors.get(uuid)
    if (!wrapper) {
      const accessory = this.getOrCreateAccessory(uuid, device.name)
      this.setAccessoryInformation(accessory, 'Virtual Device', `device-${device.deviceId}`)
      wrapper = new GarageDoorAccessory(this.api, accessory, this.connection!, device.deviceId, msg => this.log.info(msg))
      this.garageDoors.set(uuid, wrapper)
    }
    wrapper.update(device)
  }

  private getOrCreateAccessory(uuid: string, name: string): PlatformAccessory {
    const cached = this.cachedAccessories.get(uuid)
    if (cached) {
      this.cachedAccessories.delete(uuid)
      return cached
    }

    const accessory = new this.api.platformAccessory(name, uuid)
    this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
    return accessory
  }

  private setAccessoryInformation(accessory: PlatformAccessory, model: string, serialSuffix: string): void {
    const metadata = this.connection!.getPanelMetadata()
    const panelModel = metadata.primaryProductType || 'IQ Panel'
    const panelSerial = metadata.masterImei || (this.config as QolsysPlatformConfig).panelIp
    const info = accessory.getService(this.api.hap.Service.AccessoryInformation)
    info?.setCharacteristic(this.api.hap.Characteristic.Manufacturer, 'Qolsys')
    info?.setCharacteristic(this.api.hap.Characteristic.Model, `${panelModel} ${model}`)
    info?.setCharacteristic(this.api.hap.Characteristic.SerialNumber, `${panelSerial}-${serialSuffix}`)
    info?.setCharacteristic(this.api.hap.Characteristic.FirmwareRevision, metadata.primarySdkVersion || getVersion())
  }
}
