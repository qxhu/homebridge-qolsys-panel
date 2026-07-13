import type { API } from 'homebridge'
import { QolsysPlatform } from './platform.js'
import { PLATFORM_NAME } from './settings.js'

export default (api: API) => {
  api.registerPlatform(PLATFORM_NAME, QolsysPlatform)
}
