import type { QolsysMqttClient } from '../mqtt/qolsysMqttClient.js'
import type { Partition } from '../state/panelState.js'

// The panel's own PIN hash (userPin in the `user` table) is never used by this plugin, or by
// QolsysController upstream - the arm/disarm payload only carries a plain numeric userID for
// attribution in the panel's own history log, not a code. The mTLS-paired identity is the actual
// security boundary, not an app-level PIN check. Defaults match QolsysController's behavior when
// code-checking is disabled: userID 0 for arm, 1 for disarm.
const DEFAULT_ARM_USER_ID = 0
const DEFAULT_DISARM_USER_ID = 1

type Log = (msg: string) => void
const noopLog: Log = () => {}

async function sendIpcCall(client: QolsysMqttClient, innerCommand: Record<string, unknown>, log: Log = noopLog): Promise<Record<string, any>> {
  log(`Sending ipcCall: ${JSON.stringify(innerCommand)}`)
  const response = await client.sendCommand('ipcCall', {
    ipcServiceName: 'qinternalservice',
    ipcInterfaceName: 'android.os.IQInternalService',
    ipcTransactionID: 7,
    ipcRequest: [{ dataType: 'string', dataValue: JSON.stringify(innerCommand) }],
  })
  log(`ipcCall response: ${JSON.stringify(response)}`)
  return response
}

type ArmingType = 'ui_armstay' | 'ui_armaway' | 'ui_armnight'

async function arm(
  client: QolsysMqttClient,
  remoteMacFormatted: string,
  partitionId: string,
  userId: number,
  armingType: ArmingType,
  log: Log,
): Promise<void> {
  await sendIpcCall(client, {
    operation_name: armingType,
    bypass_zoneid_set: '[]',
    userID: userId,
    partitionID: Number(partitionId),
    exitSoundValue: 'ON',
    entryDelayValue: 'ON',
    multiplePartitionsSelected: false,
    instant_arming: false,
    final_exit_arming_selected: false,
    manually_selected_zones: '[]',
    operation_source: 1,
    macAddress: remoteMacFormatted,
  }, log)
}

export function armStay(client: QolsysMqttClient, remoteMacFormatted: string, partitionId: string, userId = DEFAULT_ARM_USER_ID, log: Log = noopLog): Promise<void> {
  return arm(client, remoteMacFormatted, partitionId, userId, 'ui_armstay', log)
}

export function armAway(client: QolsysMqttClient, remoteMacFormatted: string, partitionId: string, userId = DEFAULT_ARM_USER_ID, log: Log = noopLog): Promise<void> {
  return arm(client, remoteMacFormatted, partitionId, userId, 'ui_armaway', log)
}

export function armNight(client: QolsysMqttClient, remoteMacFormatted: string, partitionId: string, userId = DEFAULT_ARM_USER_ID, log: Log = noopLog): Promise<void> {
  return arm(client, remoteMacFormatted, partitionId, userId, 'ui_armnight', log)
}

async function sendDisarmOp(
  client: QolsysMqttClient,
  remoteMacFormatted: string,
  partitionId: string,
  userId: number,
  operationName: string,
  log: Log,
): Promise<void> {
  await sendIpcCall(client, {
    operation_name: operationName,
    userID: userId,
    partitionID: Number(partitionId),
    operation_source: 1,
    macAddress: remoteMacFormatted,
  }, log)
}

// panel_status/partitionID are intentionally the raw string forms here (not coerced to Number) -
// matches QolsysController's ui_delay(), which the panel appears to expect as strings for this
// specific command (unlike arm/disarm's partitionID, which is numeric).
async function sendUiDelay(client: QolsysMqttClient, remoteMacFormatted: string, partition: Partition, log: Log): Promise<void> {
  await sendIpcCall(client, {
    operation_name: 'ui_delay',
    panel_status: partition.systemStatus,
    userID: 0,
    partitionID: partition.partitionId,
    silentDisarming: false,
    operation_source: 1,
    macAddress: remoteMacFormatted,
  }, log)
}

function normalizeStatus(status: string): string {
  return status.toUpperCase().replace(/-/g, '_')
}

// The panel expects a different disarm operation depending on current state (emergency vs.
// exit-delay vs. fully armed, which additionally requires a ui_delay() priming call first) -
// mirrors QolsysController's disarm() state machine exactly.
export async function disarm(
  client: QolsysMqttClient,
  remoteMacFormatted: string,
  partition: Partition,
  userId = DEFAULT_DISARM_USER_ID,
  log: Log = noopLog,
): Promise<void> {
  const status = normalizeStatus(partition.systemStatus)
  log(`disarm(): raw systemStatus="${partition.systemStatus}" normalized="${status}" alarmState="${partition.alarmState}"`)

  if (partition.alarmState.toLowerCase() === 'alarm') {
    log('disarm(): alarm active -> disarm_from_emergency')
    await sendDisarmOp(client, remoteMacFormatted, partition.partitionId, userId, 'disarm_from_emergency', log)
    return
  }

  if (status.endsWith('_EXIT_DELAY')) {
    log('disarm(): in exit delay -> disarm_from_openlearn_sensor')
    await sendDisarmOp(client, remoteMacFormatted, partition.partitionId, userId, 'disarm_from_openlearn_sensor', log)
    return
  }

  if (status === 'ARM_STAY' || status === 'ARM_AWAY' || status === 'ARM_NIGHT') {
    log('disarm(): fully armed -> ui_delay then disarm_the_panel_from_entry_delay')
    await sendUiDelay(client, remoteMacFormatted, partition, log)
    await sendDisarmOp(client, remoteMacFormatted, partition.partitionId, userId, 'disarm_the_panel_from_entry_delay', log)
    return
  }

  log(`disarm(): status "${status}" matched no known branch (already disarmed?) - nothing sent.`)
}

// Controls a cloud-bridged (Alarm.com/ADC) "virtual device" - e.g. a MyQ garage door. Unlike
// arm/disarm, this command carries no macAddress/operation_source fields (matches
// QolsysController's virtual_device_action() exactly - the panel apparently doesn't need them
// for this operation type).
export async function setVirtualDeviceState(
  client: QolsysMqttClient,
  deviceId: string,
  funcId: number,
  funcType: number,
  state: 0 | 1,
  log: Log = noopLog,
): Promise<void> {
  const description = {
    virtualDeviceList: [
      {
        virtualDeviceId: Number(deviceId),
        virtualDeviceFunctionList: [
          {
            vdFuncId: funcId,
            vdFuncState: state,
            vdFuncBackendTimestamp: Date.now(),
            vdFuncType: funcType,
          },
        ],
      },
    ],
  }

  await sendIpcCall(client, {
    operation_name: 'send_virtual_device_description',
    virtual_device_operation: 4,
    virtual_device_description: JSON.stringify(description),
  }, log)
}
