import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { spawn } from 'node:child_process'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable, Transform } from 'node:stream'
import type { ReadableStream as WebStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'

export interface UpdateAsset {
  name: string
  size: number
  digest: string
  url: string
}

const downloadHosts = new Set(['github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com'])

export async function downloadUpdate (
  asset: UpdateAsset, directory: string, fetchFile = globalThis.fetch
): Promise<string> {
  const file = path.join(directory, asset.name)
  try {
    if ((await stat(file)).size === asset.size) {
      const existing = createHash('sha256')
      for await (const chunk of createReadStream(file)) existing.update(chunk)
      if (existing.digest('hex') === asset.digest) return file
    }
    await rm(file)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await mkdir(directory, { recursive: true })

  const signal = AbortSignal.timeout(20 * 60 * 1000)
  let url = new URL(asset.url)
  let response: Response | undefined
  for (let hop = 0; hop < 5; hop++) {
    if (!downloadHosts.has(url.host) || url.protocol !== 'https:' || url.username || url.password) {
      throw new Error('Unexpected update download location')
    }
    response = await fetchFile(url, { redirect: 'manual', signal })
    if (![301, 302, 303, 307, 308].includes(response.status)) break
    const location = response.headers.get('location')
    await response.body?.cancel()
    if (!location) throw new Error('Incomplete update redirect')
    url = new URL(location, url)
  }
  if (!response?.ok || !response.body) throw new Error('The updater could not download the MSI')

  const partial = file + '.' + randomUUID() + '.part'
  const hash = createHash('sha256')
  let bytes = 0
  const calculateHash = new Transform({
    transform (chunk: Buffer, _encoding, next) {
      bytes += chunk.length
      if (bytes > asset.size) return next(new Error('Update file is larger than expected'))
      hash.update(chunk)
      next(null, chunk)
    }
  })

  const stream = Readable.fromWeb(response.body as unknown as WebStream<Uint8Array>)
  try {
    await pipeline(stream, calculateHash, createWriteStream(partial, { flags: 'wx' }), { signal })
    if (bytes !== asset.size || hash.digest('hex') !== asset.digest) {
      throw new Error('Update file does not match the published checksum')
    }
    await rename(partial, file)
    return file
  } finally {
    await rm(partial, { force: true })
  }
}

export async function openWindowsInstaller (file: string) {
  const executable = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'msiexec.exe')
  const installer = spawn(executable, ['/i', file, '/passive', '/norestart'], {
    detached: true,
    stdio: 'ignore'
  })
  await new Promise<void>((resolve, reject) => {
    installer.once('spawn', resolve)
    installer.once('error', reject)
  })
  installer.unref()
}
