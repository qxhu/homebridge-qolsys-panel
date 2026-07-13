import type { API, CharacteristicValue, PlatformAccessory, Service } from 'homebridge'
import type { QolsysConnection } from '../qolsysConnection.js'
import type { VirtualDevice } from '../state/panelState.js'

const STATE_ON = 1 // vdFuncState.ON - confirmed as "open" via CoverServiceADC.update_adc_service in QolsysController

function findOpenCloseFunction(device: VirtualDevice) {
  return device.functions.find(f => f.funcName === 'Open/Close')
}

export function hasOpenCloseFunction(device: VirtualDevice): boolean {
  return findOpenCloseFunction(device) !== undefined
}

export class GarageDoorAccessory {
  private readonly service: Service

  constructor(
    private readonly api: API,
    accessory: PlatformAccessory,
    private readonly connection: QolsysConnection,
    private readonly deviceId: string,
    private readonly log: (msg: string) => void = () => {},
  ) {
    const { Service, Characteristic } = api.hap
    this.service = accessory.getService(Service.GarageDoorOpener) ?? accessory.addService(Service.GarageDoorOpener)

    this.service.getCharacteristic(Characteristic.TargetDoorState)
      .onSet(value => this.handleSetTargetDoorState(value))
  }

  update(device: VirtualDevice): void {
    const func = findOpenCloseFunction(device)
    if (!func) return

    const { Characteristic } = this.api.hap
    const open = func.funcState === STATE_ON
    this.service.updateCharacteristic(
      Characteristic.CurrentDoorState,
      open ? Characteristic.CurrentDoorState.OPEN : Characteristic.CurrentDoorState.CLOSED,
    )
    this.service.updateCharacteristic(
      Characteristic.TargetDoorState,
      open ? Characteristic.TargetDoorState.OPEN : Characteristic.TargetDoorState.CLOSED,
    )
  }

  private async handleSetTargetDoorState(value: CharacteristicValue): Promise<void> {
    const { Characteristic, HapStatusError, HAPStatus } = this.api.hap
    const open = value === Characteristic.TargetDoorState.OPEN
    this.log(`GarageDoorOpener TargetDoorState set to ${open ? 'OPEN' : 'CLOSED'} for device ${this.deviceId}`)
    try {
      await this.connection.setVirtualDeviceOpenClose(this.deviceId, open)
      this.log(`GarageDoorOpener command completed.`)
    }
    catch (err) {
      this.log(`GarageDoorOpener command failed: ${(err as Error).stack ?? err}`)
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE)
    }
  }
}
