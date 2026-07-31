import { pairWithPanel } from './pair.js'
import { clearPki } from './pki.js'

function parseArgs(argv: string[]): { flags: Set<string>, values: Record<string, string> } {
  const values: Record<string, string> = {}
  const flags = new Set<string>()
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--clear') {
      flags.add('clear')
      continue
    }
    if (arg.startsWith('--')) {
      values[arg.slice(2)] = argv[i + 1]
      i++
    }
  }
  return { flags, values }
}

async function main() {
  const { flags, values: args } = parseArgs(process.argv.slice(2))
  const storageDir = args.dir ?? './pki'

  if (flags.has('clear')) {
    if (!args.id) {
      console.error('--clear requires --id <identity> (the paired identity to remove).')
      process.exit(1)
    }
    await clearPki(storageDir, args.id)
    console.log(`Cleared local PKI files for identity ${args.id} under ${storageDir}.`)
    console.log('Remember to also remove the matching entry from the panel\'s IQ Remote Devices list.')
    return
  }

  const controller = new AbortController()
  const onInterrupt = () => {
    console.log('\nCancelling - closing pairing server and mDNS advertisement...')
    controller.abort()
  }
  process.on('SIGINT', onInterrupt)
  process.on('SIGTERM', onInterrupt)

  const outcome = await pairWithPanel({
    storageDir,
    pluginIp: args['plugin-ip'],
    randomMacId: args.id,
    log: msg => console.log(msg),
    signal: controller.signal,
  })

  console.log('\nPairing complete:')
  console.log(`  identity:   ${outcome.randomMacId}`)
  console.log(`  panel MAC:  ${outcome.panelMac}`)
  console.log(`  panel IP:   ${outcome.panelIp}`)
  console.log(`  PKI files:  ${outcome.pkiDir}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
