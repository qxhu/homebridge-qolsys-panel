import type { API, CharacteristicValue, PlatformAccessory, Service } from 'homebridge'
import type { QolsysConnection } from '../qolsysConnection.js'
import type { Partition } from '../state/panelState.js'

function normalizeStatus(status: string): string {
  return status.toUpperCase().replace(/-/g, '_')
}

export class SecuritySystemAccessory {
  private readonly service: Service

  constructor(
    private readonly api: API,
    accessory: PlatformAccessory,
    private readonly connection: QolsysConnection,
    private readonly partitionId: string,
    private readonly log: (msg: string) => void = () => {},
  ) {
    const { Service, Characteristic } = api.hap
    this.service = accessory.getService(Service.SecuritySystem) ?? accessory.addService(Service.SecuritySystem)

    this.service.getCharacteristic(Characteristic.SecuritySystemTargetState)
      .onSet(value => this.handleSetTargetState(value))
  }

  update(partition: Partition): void {
    const { Characteristic } = this.api.hap
    const { current, target } = this.mapStatus(partition)
    this.service.updateCharacteristic(Characteristic.SecuritySystemCurrentState, current)
    this.service.updateCharacteristic(Characteristic.SecuritySystemTargetState, target)
  }

  private async handleSetTargetState(value: CharacteristicValue): Promise<void> {
    const { Characteristic, HapStatusError, HAPStatus } = this.api.hap
    this.log(`SecuritySystemTargetState set to ${value} for partition ${this.partitionId}`)
    try {
      switch (value) {
        case Characteristic.SecuritySystemTargetState.STAY_ARM:
          await this.connection.armStay(this.partitionId)
          break
        case Characteristic.SecuritySystemTargetState.AWAY_ARM:
          await this.connection.armAway(this.partitionId)
          break
        case Characteristic.SecuritySystemTargetState.NIGHT_ARM:
          await this.connection.armNight(this.partitionId)
          break
        case Characteristic.SecuritySystemTargetState.DISARM:
          await this.connection.disarm(this.partitionId)
          break
      }
      this.log(`Command for TargetState ${value} completed.`)
    }
    catch (err) {
      this.log(`Command for TargetState ${value} failed: ${(err as Error).stack ?? err}`)
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE)
    }
  }

  // HomeKit's CurrentState has no "arming/exit delay" value - during an exit delay the system
  // isn't actually protecting yet, so CurrentState stays DISARMED (not lying about protection
  // state) while TargetState already reflects the mode it's arming into.
  private mapStatus(partition: Partition): { current: number, target: number } {
    const { Characteristic } = this.api.hap
    const status = normalizeStatus(partition.systemStatus)
    const alarmed = partition.alarmState.toLowerCase() === 'alarm'

    const target = status.startsWith('ARM_STAY')
      ? Characteristic.SecuritySystemTargetState.STAY_ARM
      : status.startsWith('ARM_AWAY')
        ? Characteristic.SecuritySystemTargetState.AWAY_ARM
        : status.startsWith('ARM_NIGHT')
          ? Characteristic.SecuritySystemTargetState.NIGHT_ARM
          : Characteristic.SecuritySystemTargetState.DISARM

    if (alarmed) {
      return { current: Characteristic.SecuritySystemCurrentState.ALARM_TRIGGERED, target }
    }

    if (status.endsWith('_EXIT_DELAY')) {
      return { current: Characteristic.SecuritySystemCurrentState.DISARMED, target }
    }

    const current = status === 'ARM_STAY'
      ? Characteristic.SecuritySystemCurrentState.STAY_ARM
      : status === 'ARM_AWAY'
        ? Characteristic.SecuritySystemCurrentState.AWAY_ARM
        : status === 'ARM_NIGHT'
          ? Characteristic.SecuritySystemCurrentState.NIGHT_ARM
          : Characteristic.SecuritySystemCurrentState.DISARMED

    return { current, target }
  }
}
