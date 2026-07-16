import { randomBytes } from 'node:crypto'
import { chmod, mkdir, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import forge from 'node-forge'

export interface PkiPaths {
  dir: string
  key: string
  cer: string
  csr: string
  secure: string
  qolsysCer: string
}

// Subject fields match QolsysController's pki.py exactly (including the trailing space in the
// CN and the empty localityName) - fidelity here is cheap insurance against the panel being
// picky about the CSR it's asked to sign.
const SUBJECT_ATTRS: forge.pki.CertificateField[] = [
  { name: 'countryName', value: 'US' },
  { shortName: 'ST', value: 'SanJose' },
  { name: 'localityName', value: '' },
  { name: 'organizationName', value: 'Qolsys Inc.' },
  { name: 'commonName', value: 'www.qolsys.com ' },
]

export function randomIdentity(): string {
  return randomBytes(6).toString('hex')
}

export function formatMac(id: string): string {
  return id.match(/.{2}/g)?.join(':') ?? id
}

export function pkiPaths(baseDir: string, id: string): PkiPaths {
  const dir = path.join(baseDir, id)
  return {
    dir,
    key: path.join(dir, `${id}.key`),
    cer: path.join(dir, `${id}.cer`),
    csr: path.join(dir, `${id}.csr`),
    secure: path.join(dir, `${id}.secure`),
    qolsysCer: path.join(dir, `${id}.qolsys`),
  }
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath)
    return true
  }
  catch {
    return false
  }
}

export async function pkiIsPaired(paths: PkiPaths): Promise<boolean> {
  return (await exists(paths.secure)) && (await exists(paths.qolsysCer))
}

function generateKeyPair(bits: number): Promise<forge.pki.rsa.KeyPair> {
  return new Promise((resolve, reject) => {
    forge.pki.rsa.generateKeyPair({ bits }, (err, keypair) => {
      if (err) reject(err)
      else resolve(keypair)
    })
  })
}

function randomSerialNumber(): string {
  const hex = forge.util.bytesToHex(forge.random.getBytesSync(16))
  return hex[0] >= '8' ? `00${hex}` : hex
}

// Idempotent: if the key/cert/CSR already exist for this identity (e.g. a retried pairing
// attempt), reuse them rather than generating a new keypair the panel hasn't seen yet.
export async function ensurePki(baseDir: string, id: string, keySize = 2048): Promise<PkiPaths> {
  const paths = pkiPaths(baseDir, id)

  if ((await exists(paths.key)) && (await exists(paths.cer)) && (await exists(paths.csr))) {
    await chmod(paths.dir, 0o700)
    await chmod(paths.key, 0o600)
    return paths
  }

  await mkdir(paths.dir, { recursive: true, mode: 0o700 })
  await chmod(paths.dir, 0o700)

  const keys = await generateKeyPair(keySize)

  const cert = forge.pki.createCertificate()
  cert.publicKey = keys.publicKey
  cert.serialNumber = randomSerialNumber()
  cert.validity.notBefore = new Date()
  cert.validity.notAfter = new Date()
  cert.validity.notAfter.setFullYear(cert.validity.notBefore.getFullYear() + 10)
  cert.setSubject(SUBJECT_ATTRS)
  cert.setIssuer(SUBJECT_ATTRS)
  cert.setExtensions([{ name: 'basicConstraints', cA: false }])
  cert.sign(keys.privateKey, forge.md.sha256.create())

  const csr = forge.pki.createCertificationRequest()
  csr.publicKey = keys.publicKey
  csr.setSubject(SUBJECT_ATTRS)
  csr.setAttributes([
    {
      name: 'extensionRequest',
      extensions: [{ name: 'basicConstraints', cA: false }],
    },
  ])
  csr.sign(keys.privateKey, forge.md.sha256.create())

  await writeFile(paths.key, forge.pki.privateKeyToPem(keys.privateKey), { mode: 0o600 })
  await chmod(paths.key, 0o600)
  await writeFile(paths.cer, forge.pki.certificateToPem(cert))
  await writeFile(paths.csr, forge.pki.certificationRequestToPem(csr))

  return paths
}
