export const MQTT_PORT = 8883

// Fixed topic the panel listens on for every outgoing command (arm/disarm, syncdatabase,
// pingevent, etc.) - see QolsysController's mqtt_command.py, every MQTTCommand._topic is this.
export const TOPIC_COMMAND = 'mastermeid'

// Panel's push channel for zone/arming/alarm state changes and database updates.
export const TOPIC_PANEL_EVENTS = 'iq2meid'

export function responseTopic(remoteMacFormatted: string): string {
  return `response_${remoteMacFormatted}`
}
