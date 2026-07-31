import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { HomebridgePluginUiServer } from '@homebridge/plugin-ui-utils'
import { getLocalIp } from '../pairing/network.js'
import { pairWithPanel } from '../pairing/pair.js'
import { clearPki } from '../pairing/pki.js'

interface StartPairingPayload {
  pkiDir: string
}

interface ClearIdentityPayload {
  pkiDir: string
  identity: string
}

class PluginUiServer extends HomebridgePluginUiServer {
  // One pairing attempt at a time - a second /start-pairing call while one is already running
  // would otherwise open a second mDNS advertisement/TLS listener racing the first.
  private pairingController: AbortController | null = null

  constructor() {
    super()

    // Default location for paired identities: under Homebridge's own storage path, so it
    // persists across plugin upgrades and doesn't need a user-chosen directory.
    this.onRequest('/default-pki-dir', async () => {
      const storagePath = this.homebridgeStoragePath
      if (!storagePath) throw new Error('Could not determine Homebridge storage path.')
      return { pkiDir: path.join(storagePath, 'qolsys-panel', 'pki') }
    })

    this.onRequest('/list-identities', async (payload: { pkiDir: string }) => {
      try {
        const entries = await readdir(payload.pkiDir, { withFileTypes: true })
        return { identities: entries.filter(e => e.isDirectory()).map(e => e.name) }
      }
      catch {
        return { identities: [] }
      }
    })

    this.onRequest('/start-pairing', async (payload: StartPairingPayload) => {
      if (this.pairingController) {
        throw new Error('A pairing attempt is already in progress.')
      }

      const controller = new AbortController()
      this.pairingController = controller

      // Fire-and-forget: pairing can take up to 5 minutes (waiting on a physical button press on
      // the panel), so this responds immediately and streams progress via pushEvent instead of
      // holding the request open.
      pairWithPanel({
        storageDir: payload.pkiDir,
        pluginIp: getLocalIp(),
        signal: controller.signal,
        log: message => this.pushEvent('qolsys-pairing-log', { message }),
      })
        .then((outcome) => {
          this.pushEvent('qolsys-pairing-done', { success: true, ...outcome })
        })
        .catch((err) => {
          this.pushEvent('qolsys-pairing-done', { success: false, error: (err as Error).message })
        })
        .finally(() => {
          this.pairingController = null
        })

      return { started: true }
    })

    this.onRequest('/cancel-pairing', async () => {
      this.pairingController?.abort()
      return { cancelled: true }
    })

    this.onRequest('/clear-identity', async (payload: ClearIdentityPayload) => {
      if (this.pairingController) {
        throw new Error('Cancel the in-progress pairing attempt first.')
      }
      await clearPki(payload.pkiDir, payload.identity)
      return { cleared: true }
    })

    this.ready()
  }
}

function startPluginUiServer(): PluginUiServer {
  return new PluginUiServer()
}

startPluginUiServer()
