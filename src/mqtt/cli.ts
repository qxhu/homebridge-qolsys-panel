import { appendFile, mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { formatMac } from '../pairing/pki.js'
import { getLocalIp } from '../pairing/network.js'
import { isDbChangedEvent, PanelDatabase } from '../state/liveUpdate.js'
import { parseFullDbData } from '../state/panelState.js'
import { QolsysMqttClient } from './qolsysMqttClient.js'
import { initializeSession } from './session.js'

function printState(label: string, fullDbData: unknown): void {
  const { partitions, zones, virtualDevices } = parseFullDbData(fullDbData)
  console.log(`\n${label}`)
  for (const p of partitions) {
    console.log(`  partition ${p.partitionId} "${p.name}": systemStatus=${p.systemStatus} alarmState=${p.alarmState}`)
  }
  for (const z of zones) {
    console.log(`  zone ${z.zoneId} "${z.name}" [${z.sensorType}/${z.group}]: ${z.status} (battery: ${z.batteryStatus})`)
  }
  for (const d of virtualDevices) {
    console.log(`  virtual device ${d.deviceId} "${d.name}": ${JSON.stringify(d.functions)}`)
  }
}

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      args[arg.slice(2)] = argv[i + 1]
      i++
    }
  }
  return args
}

async function findPairedId(storageDir: string): Promise<string> {
  const entries = await readdir(storageDir, { withFileTypes: true })
  const dirs = entries.filter(e => e.isDirectory())
  if (dirs.length === 0) throw new Error(`No paired identity found under ${storageDir} - run "npm run pair" first.`)
  if (dirs.length > 1) throw new Error(`Multiple identities under ${storageDir} - pass --id explicitly: ${dirs.map(d => d.name).join(', ')}`)
  return dirs[0].name
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const storageDir = args.dir ?? './pki'
  const panelIp = args['panel-ip']
  if (!panelIp) throw new Error('--panel-ip is required')

  const id = args.id ?? await findPairedId(storageDir)
  const paths = {
    dir: path.join(storageDir, id),
    key: path.join(storageDir, id, `${id}.key`),
    cer: path.join(storageDir, id, `${id}.cer`),
    csr: path.join(storageDir, id, `${id}.csr`),
    secure: path.join(storageDir, id, `${id}.secure`),
    qolsysCer: path.join(storageDir, id, `${id}.qolsys`),
  }

  const remoteMacFormatted = formatMac(id)
  const pluginIp = args['plugin-ip'] ?? getLocalIp()

  const eventLogPath = '/tmp/qolsys-events.ndjson'
  const db = new PanelDatabase()

  const client = new QolsysMqttClient(
    panelIp,
    paths,
    remoteMacFormatted,
    msg => console.log(msg),
    (event) => {
      appendFile(eventLogPath, `${JSON.stringify(event)}\n`).catch(() => {})

      if (!isDbChangedEvent(event)) {
        console.log('[panel event]', JSON.stringify(event).slice(0, 200))
        return
      }

      db.applyDbChanged(event)
      const table = event.uri.slice(event.uri.lastIndexOf('/') + 1)
      console.log(`[db ${event.dbOperation}] ${table}`, event.contentValues ?? '')
      printState(`state after ${table} ${event.dbOperation}:`, db.toFullDbData())
    },
  )

  console.log(`Connecting to panel at ${panelIp} as ${remoteMacFormatted} (plugin IP ${pluginIp})...`)
  await client.connect()

  console.log('Running session init: connect -> pingevent -> pair_status_request -> syncdatabase...')
  const result = await initializeSession(client, pluginIp, remoteMacFormatted, 'homebridge-qolsys-panel')

  console.log(`master IMEI: ${result.masterImei}`)
  console.log(`primary product type: ${result.primaryProductType}`)

  const outDir = '/tmp/qolsys-fulldbdata'
  await mkdir(outDir, { recursive: true })
  const outFile = path.join(outDir, `${Date.now()}.json`)
  await writeFile(outFile, JSON.stringify(result.fullDbData, null, 2))
  console.log(`Wrote raw fulldbdata to ${outFile}`)

  db.loadFullDbData(result.fullDbData)
  printState('initial state:', result.fullDbData)

  const watchSeconds = Number(args.watch ?? '20')
  console.log(`\nStaying connected for ${watchSeconds}s to observe any panel events (try opening a door/window, or arm/disarm)...`)
  await new Promise(resolve => setTimeout(resolve, watchSeconds * 1000))

  await client.disconnect()
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
