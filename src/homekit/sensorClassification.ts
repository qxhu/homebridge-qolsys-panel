export type SensorKind = 'contact' | 'motion' | 'smoke' | 'co' | 'leak'

// Only sensor types with a clean 1:1 HomeKit service exist here. Panel-internal device types
// (Keypad, TakeoverModule, Bluetooth, KeyFob, Siren...) and types with no good HomeKit primitive
// (Glass_Break, Freeze, Heat, Tilt, Shock) are intentionally left unclassified (null) rather than
// guessed at - see ha-qolsys-panel's binary_sensor.py device_class table for the exact set this
// mirrors. door_window/motion/water/keypad/takeovermodule are exact-matched against real panel
// data (sensortype field: "Door_Window", "Motion", "Water", "Keypad", "TakeoverModule"); smoke/co
// use substring matching since this panel has none installed to confirm the exact raw string
// against (the field isn't consistently cased/delimited across types - e.g. "TakeoverModule" has
// no underscore where "Door_Window" does - so exact-matching an unconfirmed string is a real risk
// of silently never classifying a real smoke/CO sensor).
export function classifySensor(sensorType: string): SensorKind | null {
  const t = sensorType.toLowerCase()

  if (t === 'door_window' || t === 'door_window_m') return 'contact'
  if (t === 'motion' || t === 'panel_motion') return 'motion'
  if (t.includes('smoke')) return 'smoke'
  if (t.includes('co_detector') || t === 'codetector' || t.includes('carbonmonoxide')) return 'co'
  if (t === 'water') return 'leak'

  return null
}
