import { getLocalIp } from './network.js'
import { PairingServer } from './pairingServer.js'
import { ensurePki, formatMac, pkiIsPaired, randomIdentity } from './pki.js'

export interface PairOptions {
  storageDir: string
  pluginIp?: string
  randomMacId?: string
  timeoutMs?: number
  log?: (msg: string) => void
  signal?: AbortSignal
}

export interface PairOutcome {
  randomMacId: string
  panelMac: string
  panelIp: string
  pkiDir: string
}

export async function pairWithPanel(options: PairOptions): Promise<PairOutcome> {
  const log = options.log ?? (() => {})
  const pluginIp = options.pluginIp ?? getLocalIp()
  const randomMacId = options.randomMacId ?? randomIdentity()

  const paths = await ensurePki(options.storageDir, randomMacId)

  if (await pkiIsPaired(paths)) {
    log(`Identity ${formatMac(randomMacId)} is already paired (found existing .secure/.qolsys files) - reusing it.`)
    return { randomMacId, panelMac: '', panelIp: '', pkiDir: paths.dir }
  }

  const server = new PairingServer(pluginIp, randomMacId, paths, log)
  await server.start()

  try {
    const result = await server.waitForPairing(options.timeoutMs, options.signal)
    log(`Paired with panel ${result.panelMac} at ${result.panelIp}.`)
    return { randomMacId, panelMac: result.panelMac, panelIp: result.panelIp, pkiDir: paths.dir }
  }
  finally {
    await server.stop()
  }
}
