import type { QolsysMqttClient } from './qolsysMqttClient.js'

export interface PanelInitResult {
  masterImei: string
  primaryProductType: string
  primarySdkVersion: string
  fullDbData: unknown
}

// Spoofed IQ Remote identity fields for the connect_v204 handshake - values QolsysController
// sends verbatim (software version, product type, checksum) to match what a real IQ Remote
// reports. Untested territory to change, so kept as-is rather than guessed at.
const FAKE_BATTERY_FIELDS = {
  current_battery_status: 'Normal',
  remote_panel_battery_percentage: 100,
  remote_panel_battery_temperature: 430,
  remote_panel_battery_status: 3,
  remote_panel_battery_scale: 100,
  remote_panel_battery_voltage: 4102,
  remote_panel_battery_present: true,
  remote_panel_battery_technology: '',
  remote_panel_battery_level: 100,
  remote_panel_battery_health: 2,
  remote_panel_plugged: 1,
}

// The panel's own docs label this "Keepalive command": QolsysController resends it every
// mqtt_ping seconds (default 300) for the connection's entire lifetime via a dedicated background
// task, not just once at connect - the panel appears to use it to decide whether this remote is
// still "Active", separate from (and in addition to) the underlying MQTT/TLS session staying up.
export function sendPingKeepalive(
  client: QolsysMqttClient,
  pluginIp: string,
  remoteMacFormatted: string,
): Promise<Record<string, any>> {
  return client.sendCommand('pingevent', {
    remote_panel_status: 'Active',
    macAddress: remoteMacFormatted,
    ipAddress: pluginIp,
    ...FAKE_BATTERY_FIELDS,
  })
}

// Runs the same handshake QolsysController's mqtt_initialize_session_task does: connect (which
// doubles as completing pairing on first use), a ping, a pairing-status check, then the full
// database sync that seeds our view of partitions/zones/devices.
export async function initializeSession(
  client: QolsysMqttClient,
  pluginIp: string,
  remoteMacFormatted: string,
  remoteClientId: string,
  log: (msg: string) => void = () => {},
): Promise<PanelInitResult> {
  const dhcpInfo = {
    ipaddress: '',
    gateway: '',
    netmask: '',
    dns1: '',
    dns2: '',
    dhcpServer: '',
    leaseDuration: '',
  }

  const connectResponse = await client.sendCommand('connect_v204', {
    ipAddress: pluginIp,
    pairing_request: true,
    macAddress: remoteMacFormatted,
    remoteClientID: remoteClientId,
    softwareVersion: '4.4.1',
    productType: 'tab07_rk68',
    bssid: '',
    lastUpdateChecksum: '2132501716',
    dealerIconsCheckSum: '',
    remote_feature_support_version: '1',
    ...FAKE_BATTERY_FIELDS,
    dhcpInfo: JSON.stringify(dhcpInfo),
  })

  log(`connect_v204 response keys: ${Object.keys(connectResponse).join(', ')}`)

  const pingResponse = await sendPingKeepalive(client, pluginIp, remoteMacFormatted)
  log(`pingevent response keys: ${Object.keys(pingResponse).join(', ')}`)

  const pairStatusResponse = await client.sendCommand('pair_status_request')
  log(`pair_status_request response keys: ${Object.keys(pairStatusResponse).join(', ')}`)

  const dbResponse = await client.sendCommand('syncdatabase', {}, 60_000)
  log(`syncdatabase response keys: ${Object.keys(dbResponse).join(', ')}`)

  return {
    masterImei: connectResponse.master_imei ?? '',
    primaryProductType: connectResponse.primary_product_type ?? '',
    primarySdkVersion: String(connectResponse.primary_sdk_version ?? ''),
    fullDbData: dbResponse.fulldbdata,
  }
}
