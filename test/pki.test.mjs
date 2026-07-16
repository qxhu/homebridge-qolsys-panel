import assert from 'node:assert/strict'
import { mkdtemp, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { ensurePki } from '../dist/pairing/pki.js'

test('stores pairing material in owner-only paths', async () => {
  const baseDir = await mkdtemp(path.join(os.tmpdir(), 'qolsys-pki-'))
  const paths = await ensurePki(baseDir, 'aabbccddeeff', 512)
  assert.equal((await stat(paths.dir)).mode & 0o777, 0o700)
  assert.equal((await stat(paths.key)).mode & 0o777, 0o600)
})
