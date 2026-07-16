import type { TLSSocket } from 'node:tls'

type PendingRead =
  | { kind: 'chunk', resolve: (buf: Buffer) => void, reject: (err: Error) => void }
  | { kind: 'until', delimiter: Buffer, resolve: (buf: Buffer) => void, reject: (err: Error) => void }

const MAX_HANDSHAKE_BYTES = 1024 * 1024

// Buffers incoming TLS data so the pairing handshake can be written as a linear sequence of
// awaits (readChunk / readUntil) instead of a stateful 'data' event handler, mirroring the
// asyncio.StreamReader.read()/readuntil() calls QolsysController's pairing_server.py makes.
export class SocketReader {
  private buffer = Buffer.alloc(0)
  private pending: PendingRead | null = null
  private closed = false
  private closeError: Error | null = null

  constructor(socket: TLSSocket) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      if (this.buffer.length > MAX_HANDSHAKE_BYTES) {
        this.closeError = new Error(`Pairing handshake exceeded ${MAX_HANDSHAKE_BYTES} bytes`)
        socket.destroy(this.closeError)
      }
      this.tryResolve()
    })
    socket.on('close', () => {
      this.closed = true
      this.tryResolve()
    })
    socket.on('error', (err: Error) => {
      this.closeError = err
      this.tryResolve()
    })
  }

  readChunk(): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      this.pending = { kind: 'chunk', resolve, reject }
      this.tryResolve()
    })
  }

  readUntil(delimiter: Buffer): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      this.pending = { kind: 'until', delimiter, resolve, reject }
      this.tryResolve()
    })
  }

  private tryResolve(): void {
    const pending = this.pending
    if (!pending) return

    if (pending.kind === 'chunk' && this.buffer.length > 0) {
      const chunk = this.buffer
      this.buffer = Buffer.alloc(0)
      this.pending = null
      pending.resolve(chunk)
      return
    }

    if (pending.kind === 'until') {
      const idx = this.buffer.indexOf(pending.delimiter)
      if (idx !== -1) {
        const end = idx + pending.delimiter.length
        const result = Buffer.from(this.buffer.subarray(0, end))
        this.buffer = Buffer.from(this.buffer.subarray(end))
        this.pending = null
        pending.resolve(result)
        return
      }
    }

    if (this.closed || this.closeError) {
      this.pending = null
      pending.reject(this.closeError ?? new Error('Socket closed before expected data arrived'))
    }
  }
}
