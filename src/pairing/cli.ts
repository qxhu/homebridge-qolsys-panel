import { pairWithPanel } from './pair.js'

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

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const storageDir = args.dir ?? './pki'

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
