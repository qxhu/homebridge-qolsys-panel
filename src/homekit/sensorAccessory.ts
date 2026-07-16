import type { API, PlatformAccessory, Service } from 'homebridge'
import type { Zone } from '../state/panelState.js'
import { classifySensor } from './sensorClassification.js'

// One universal check across every zone/sensor type, matching ha-qolsys-panel's actual
// ZonesSensor.is_on exactly (confirmed against the qolsys_controller PyPI package's ZoneStatus
// enum) rather than per-sensor-type string comparisons. Notably "Active" is the nominal/idle
// reporting value (zone armed and monitoring, no detection) while "Activated" is the real
// triggered state - conflating the two (as an earlier version of this function did for motion,
// matching on "active") makes a motion sensor permanently show as triggered.
const TRIGGERED_STATUSES = new Set(['open', 'alarmed', 'activated', 'disconnected', 'inactive'])

function isTriggered(zone: Zone): boolean {
  return TRIGGERED_STATUSES.has(zone.status.toLowerCase())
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
