import type { PlatformConfig } from 'homebridge'
import { readFileSync } from 'node:fs'

export const PLUGIN_NAME = 'homebridge-qolsys-panel'

export const PLATFORM_NAME = 'Qolsys-Panel'

export interface QolsysPlatformConfig extends PlatformConfig {
  panelIp: string
  // Directory holding one subfolder per paired identity (npm run pair's --dir), e.g.
  // "<storagePath>/qolsys-panel/pki". Auto-detects the identity if exactly one is paired.
  pkiDir: string
  identity?: string
  pluginIp?: string
  // Numeric userID (not a PIN) of a dedicated panel user, used for attribution in the panel's own
  // history log - see panelCommands.ts for why no actual code is transmitted. Falls back to
  // QolsysController's own defaults (0 arm / 1 disarm) if omitted.
  armUserId?: number
  disarmUserId?: number
}

export function getVersion() {
  const json = JSON.parse(
    readFileSync(
      new URL('../package.json', import.meta.url),
      'utf-8',
    ),
  )
  return json.version
}
