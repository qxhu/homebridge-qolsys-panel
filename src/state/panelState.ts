import { findTable } from './rawDb.js'

export interface Zone {
  zoneId: string
  partitionId: string
  name: string
  sensorType: string // raw panel value, e.g. "Door_Window", "Motion", "Smoke_M", "TakeoverModule"
  group: string // raw panel value, e.g. "entryexitdelay", "fixedintrusion", "takeovermodule"
  status: string // raw panel value, e.g. "Closed", "Open", "Active"
  batteryStatus: string
}

export interface Partition {
  partitionId: string
  name: string
  systemStatus: string // raw QolsysSettings SYSTEM_STATUS value, e.g. "DISARM", "ARM_STAY", "ARM_AWAY"
  alarmState: string // raw State ALARM_STATE value, e.g. "None", "Alarm"
}

// Cloud-bridged devices (Alarm.com/ADC - e.g. a MyQ garage door) show up in the panel's own
// database as "virtual devices" rather than physical sensor/zwave/zigbee rows. func_list is a
// JSON-encoded array of controllable functions; vdFuncType 1 = BINARY_ACTUATOR (Open/Close,
// confirmed against a real garage door), 3 = LIGHT, 10 = MALFUNCTION, 12 = DIMMER.
export interface VirtualDeviceFunction {
  funcId: number
  funcName: string
  funcType: number
  funcState: number
  funcLocalControl: number
}

export interface VirtualDevice {
  deviceId: string
  name: string
  functions: VirtualDeviceFunction[]
}

export interface PanelState {
  partitions: Partition[]
  zones: Zone[]
  virtualDevices: VirtualDevice[]
}

// `qolsyssettings` and `state` are both generic per-partition name/value stores (same shape,
// different tables for historical panel-firmware reasons) - SYSTEM_STATUS lives in the former,
// ALARM_STATE in the latter, both observed in panel syncdatabase payloads.
function findSetting(rows: Array<Record<string, string>>, partitionId: string, name: string): string | undefined {
  return rows.find(row => row.partition_id === partitionId && row.name === name)?.value
}

function parseVirtualDevices(rows: Array<Record<string, string>>): VirtualDevice[] {
  return rows.map((row) => {
    let functions: VirtualDeviceFunction[] = []
    try {
      const raw = JSON.parse(row.func_list ?? '[]')
      functions = raw.map((f: Record<string, number | string>) => ({
        funcId: Number(f.vdFuncId),
        funcName: String(f.vdFuncName),
        funcType: Number(f.vdFuncType),
        funcState: Number(f.vdFuncState),
        funcLocalControl: Number(f.vdFuncLocalControl),
      }))
    }
    catch {
      // Malformed/empty func_list - device just has no controllable functions.
    }
    return { deviceId: row.device_id, name: row.name, functions }
  })
}

export function parseFullDbData(fullDbData: unknown): PanelState {
  const partitionRows = findTable(fullDbData, 'partition')
  const sensorRows = findTable(fullDbData, 'sensor')
  const qolsysSettingsRows = findTable(fullDbData, 'qolsyssettings')
  const stateRows = findTable(fullDbData, 'state')
  const virtualDeviceRows = findTable(fullDbData, 'virtual_device')

  const partitions: Partition[] = partitionRows.map(row => ({
    partitionId: row.partition_id,
    name: row.name,
    systemStatus: findSetting(qolsysSettingsRows, row.partition_id, 'SYSTEM_STATUS') ?? 'unknown',
    alarmState: findSetting(stateRows, row.partition_id, 'ALARM_STATE') ?? 'unknown',
  }))

  const zones: Zone[] = sensorRows.map(row => ({
    zoneId: row.zoneid,
    partitionId: row.partition_id,
    name: row.sensorname,
    sensorType: row.sensortype,
    group: row.sensorgroup,
    status: row.sensorstatus,
    batteryStatus: row.battery_status,
  }))

  const virtualDevices = parseVirtualDevices(virtualDeviceRows)

  return { partitions, zones, virtualDevices }
}
