import type { ServerResponse } from 'node:http'
import type { Readable } from 'node:stream'

/** Largest JSON body exchanged with a peer unless a route allows more. */
export const MAX_BODY = 2 * 1024 * 1024

export async function jsonBody(stream: Readable, limit = MAX_BODY): Promise<unknown> {
  const chunks: Buffer[] = []
  let bytes = 0
  for await (const chunk of stream) {
    bytes += chunk.length
    if (bytes > limit) throw new Error('请求过大。')
    chunks.push(Buffer.from(chunk))
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

export function respond(response: ServerResponse, code: number, data: unknown): void {
  response.writeHead(code, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  response.end(JSON.stringify(data))
}

/** Writes to a response, waiting while the peer is slow; fails once it disconnects. */
export async function write(response: ServerResponse, text: string): Promise<void> {
  if (!response.write(text))
    await new Promise<void>((resolve) => {
      const done = (): void => {
        response.off('drain', done)
        response.off('close', done)
        resolve()
      }
      response.once('drain', done)
      response.once('close', done)
    })
  if (response.destroyed) throw new Error('连接已断开。')
}
