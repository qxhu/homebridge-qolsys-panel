import type { API, PlatformAccessory, Service } from 'homebridge'
import type { Zone } from '../state/panelState.js'
import { classifySensor } from './sensorClassification.js'

// "Closed"/"Normal" are the confirmed real-panel idle values (from a live capture) for
// door/window and water sensors respectively; everything else is treated as the triggered state.
// Motion has no confirmed "Active" example from this panel's data (all zones were idle during
// capture) but matches ha-qolsys-panel's status handling.
function isTriggered(zone: Zone): boolean {
  const status = zone.status.toLowerCase()
  switch (classifySensor(zone.sensorType)) {
    case 'contact': return status !== 'closed'
    case 'motion': return status === 'active'
    case 'smoke': return status !== 'normal'
    case 'co': return status !== 'normal'
    case 'leak': return status !== 'normal'
    default: return false
  }
}

export class SensorAccessory {
  private readonly service: Service | null
  readonly kind: ReturnType<typeof classifySensor>

  constructor(
    private readonly api: API,
    accessory: PlatformAccessory,
    zone: Zone,
  ) {
    const { Service } = api.hap
    this.kind = classifySensor(zone.sensorType)

    switch (this.kind) {
      case 'contact':
        this.service = accessory.getService(Service.ContactSensor) ?? accessory.addService(Service.ContactSensor)
        break
      case 'motion':
        this.service = accessory.getService(Service.MotionSensor) ?? accessory.addService(Service.MotionSensor)
        break
      case 'smoke':
        this.service = accessory.getService(Service.SmokeSensor) ?? accessory.addService(Service.SmokeSensor)
        break
      case 'co':
        this.service = accessory.getService(Service.CarbonMonoxideSensor) ?? accessory.addService(Service.CarbonMonoxideSensor)
        break
      case 'leak':
        this.service = accessory.getService(Service.LeakSensor) ?? accessory.addService(Service.LeakSensor)
        break
      default:
        this.service = null
    }

    this.service?.setCharacteristic(api.hap.Characteristic.Name, zone.name)
    if (this.service) this.update(zone)
  }

  update(zone: Zone): void {
    if (!this.service) return
    const { Characteristic } = this.api.hap
    const triggered = isTriggered(zone)

    switch (this.kind) {
      case 'contact':
        this.service.updateCharacteristic(
          Characteristic.ContactSensorState,
          triggered ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED : Characteristic.ContactSensorState.CONTACT_DETECTED,
        )
        break
      case 'motion':
        this.service.updateCharacteristic(Characteristic.MotionDetected, triggered)
        break
      case 'smoke':
        this.service.updateCharacteristic(
          Characteristic.SmokeDetected,
          triggered ? Characteristic.SmokeDetected.SMOKE_DETECTED : Characteristic.SmokeDetected.SMOKE_NOT_DETECTED,
        )
        break
      case 'co':
        this.service.updateCharacteristic(
          Characteristic.CarbonMonoxideDetected,
          triggered ? Characteristic.CarbonMonoxideDetected.CO_LEVELS_ABNORMAL : Characteristic.CarbonMonoxideDetected.CO_LEVELS_NORMAL,
        )
        break
      case 'leak':
        this.service.updateCharacteristic(
          Characteristic.LeakDetected,
          triggered ? Characteristic.LeakDetected.LEAK_DETECTED : Characteristic.LeakDetected.LEAK_NOT_DETECTED,
        )
        break
    }
  }
}
