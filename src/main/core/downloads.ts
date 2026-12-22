import type { ServerResponse } from 'node:http'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { Transfer } from '../../shared/types'
import { CHUNK_SIZE, SourceChanged, SourceVerifier } from './files'
import { respond } from './http'

// At most two 4 MiB source blocks per response, including while the socket drains.
const MAX_FILE_RESPONSES = 6
type Source = Pick<Transfer, 'id' | 'sha256' | 'size' | 'sourcePath'>

/** The verifier also indexes outgoing attachments during preparation. No file bytes persist here. */
export class AttachmentDownloads {
  readonly verifier = new SourceVerifier()
  private serving = 0
  private readonly waitingReads: (() => void)[] = []
  private stopping = false

  close(): void {
    this.stopping = true
    this.verifier.close()
  }

  async serve(
    response: ServerResponse,
    method: 'GET' | 'HEAD',
    rangeHeader: string | undefined,
    authorized: () => Source | undefined
  ): Promise<void> {
    const file = authorized()
    if (!file) {
      respond(response, 403, { error: '无权访问此文件。' })
      return
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader ?? '')
    if (!range) {
      respond(response, 416, { error: '请使用分段传输。' })
      return
    }
    const start = Number(range[1]),
      end = range[2] ? Number(range[2]) : Math.min(start + CHUNK_SIZE - 1, file.size - 1)
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      start >= file.size ||
      end >= file.size ||
      end - start + 1 > CHUNK_SIZE
    ) {
      respond(response, 416, { error: '无效文件区间。' })
      return
    }
    if (this.waitingReads.length >= 96) {
      respond(response, 503, { error: '传输繁忙，请稍后重试。' })
      return
    }
    // Rebuilding a large file's index after restart can take longer than the peer's idle timeout.
    const progress = setInterval(() => {
      if (!response.destroyed && !response.headersSent) response.writeProcessing()
    }, 10_000)
    if (this.serving >= MAX_FILE_RESPONSES)
      await new Promise<void>((resolve) => this.waitingReads.push(resolve))
    else this.serving++
    try {
      if (this.stopping || response.destroyed) return
      let bytes: Buffer
      try {
        bytes = await this.verifier.read(file.sourcePath, file, start, end)
      } catch (error) {
        if (this.stopping || response.destroyed) return
        if (error instanceof SourceChanged) respond(response, 409, { error: error.message })
        else respond(response, 410, { error: '发送方原文件已移动、删除或不可读。' })
        return
      }
      if (this.stopping || response.destroyed) return
      // The message could have been deleted while we were waiting or verifying.
      const current = authorized()
      if (
        !current ||
        current.id !== file.id ||
        current.sha256 !== file.sha256 ||
        current.size !== file.size
      ) {
        respond(response, 403, { error: '无权访问此文件。' })
        return
      }
      response.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': bytes.length,
        'Content-Range': `bytes ${start}-${end}/${file.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store'
      })
      if (method === 'HEAD') response.end()
      else await pipeline(Readable.from([bytes]), response)
    } finally {
      clearInterval(progress)
      const next = this.waitingReads.shift()
      if (next) next()
      else this.serving--
    }
  }
}
