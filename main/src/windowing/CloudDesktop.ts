import { app, screen, type Point, type Rectangle } from 'electron'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import type { OcrCaptureFailure, OcrReportImage, OcrScanDiagnostic, ScreenItem } from '../../../ipc/types'
import { repeatedMissingUniqueMod, shouldRereadScreen, uniqueRereadCheck, type UniqueRereadCheck } from './UniqueReread'

type Foreground = Rectangle & {
  handle: string
  title: string
  process: string
  pid: number
}

const run = promisify(execFile)

type BridgeMessage =
  | { type: 'foreground'; foreground: Foreground | null }
  | { type: 'result'; id: number; result?: unknown; error?: string }

type ChatStatus = 'ok' | 'focus' | 'layout' | 'invalid' | 'held' | 'input'
type ScanMode = 'scan' | 'scan-detailed' | 'text'
type BridgeRequest =
  | { mode: ScanMode; x: number; y: number; reportImage?: true; advancedMods?: true; refine?: true; trigger?: number }
  | { mode: 'chat'; text: string; submit: boolean; trigger: number }

type CaptureReading = { item?: ScreenItem; failure?: OcrCaptureFailure; report?: OcrScanDiagnostic; reportImage?: OcrReportImage }

class CaptureError extends Error {
  constructor (readonly failure: OcrCaptureFailure, message: string) {
    super(message)
  }
}

export class CloudDesktop extends EventEmitter {
  current: Foreground | null = null
  private worker?: ChildProcessWithoutNullStreams
  private nextId = 0
  private pending?: {
    id: number
    timeout: NodeJS.Timeout
    advancedMods?: true
    resolve: (value: unknown) => void
    reject: (error: Error) => void
  }
  private restart?: NodeJS.Timeout
  private stopping = false
  private bound?: Pick<Foreground, 'handle' | 'pid'>
  private reportImagesEnabled = false
  private reportImages?: { id: string; first?: OcrReportImage; retry?: OcrReportImage }
  private reportImageTimer?: NodeJS.Timeout
  private needsUniqueReread?: UniqueRereadCheck
  private readonly helper = process.env.POE_CAPTURE_HELPER ||
    path.join(process.resourcesPath, 'boosteroid-ocr.exe')

  constructor (private reportError: (message: string) => void) {
    super()
    const appRoot = app.getAppPath()
    const catalogueFile = 'data/en/screen-mod-context.json'
    void readFile(path.join(appRoot, catalogueFile), 'utf8')
      .catch(() => readFile(path.resolve(appRoot, '../renderer/dist', catalogueFile), 'utf8'))
      .then(data => { this.needsUniqueReread = uniqueRereadCheck(JSON.parse(data).explicit) })
      .catch(() => this.reportError('Le catalogue OCR des objets uniques est indisponible.'))
    app.on('before-quit', () => {
      this.stopping = true
      clearTimeout(this.restart)
      // Let the native helper release a key it is holding before it exits.
      if (this.pending?.advancedMods) this.worker?.stdin.end()
      else this.worker?.kill()
    })
  }

  start () {
    const child = spawn(this.helper, ['--serve', String(process.pid)], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] })
    this.worker = child
    const stream = createInterface({ input: child.stdout })
    stream.on('line', (line) => {
      let message: BridgeMessage
      try {
        message = JSON.parse(line) as BridgeMessage
      } catch {
        this.reportError('Réponse du service de lecture illisible.')
        return
      }
      if (message?.type === 'foreground') {
        this.current = message.foreground
        this.emit('change', this.current)
      } else if (message?.type === 'result' && this.pending?.id === message.id) {
        const request = this.takePending()!
        if (message.error) request.reject(new Error(message.error))
        else request.resolve(message.result ?? undefined)
      }
    })
    child.stdin.on('error', () => {
      if (this.worker === child) {
        this.takePending()?.reject(new CaptureError('capture-helper-unavailable', 'Le service de lecture est indisponible.'))
        if (!this.stopping) child.kill()
      }
    })
    child.stderr.on('data', (bytes: Buffer) => this.reportError(bytes.toString().trim()))
    child.once('error', (error) => this.reportError(error.message))
    child.once('close', () => {
      stream.close()
      if (this.worker !== child) return
      this.worker = undefined
      this.takePending()?.reject(new CaptureError('capture-helper-unavailable', 'Le service de lecture a redémarré.'))
      this.current = null
      this.emit('change', null)
      if (!this.stopping) this.restart = setTimeout(() => this.start(), 2500)
    })
  }

  isTarget (current: Foreground | null) {
    if (!current || current.pid === process.pid) return false
    if (this.bound && current.handle === this.bound.handle && current.pid === this.bound.pid) return true
    return /boosteroid/i.test(current.process) ||
      /boosteroid|path of exile(?!\s*2)/i.test(current.title)
  }

  bindCurrent () {
    const current = this.current
    if (!current || current.pid === process.pid || /^(explorer|ShellExperienceHost)$/i.test(current.process)) return
    this.bound = { handle: current.handle, pid: current.pid }
    this.emit('change', current)
  }

  async readItem (point: Point) {
    return this.dipItem(await this.readForeground<ScreenItem>(point, 'scan'))
  }

  private dipItem (item?: ScreenItem) {
    return item?.tooltipBounds ? {
      ...item, tooltipBounds: screen.screenToDipRect(null, item.tooltipBounds)
    } : item
  }

  setReportImagesEnabled (enabled: boolean) {
    this.reportImagesEnabled = enabled
    if (!enabled) {
      clearTimeout(this.reportImageTimer)
      this.reportImages = undefined
    }
  }

  getReportImage (id: string | undefined, useRetry: boolean | undefined) {
    const images = this.reportImages
    if (!id || !images || images.id !== id) return
    return useRetry ? images.retry : images.first
  }

  private async readItemDetailed (point: Point, trigger?: number, refine?: true): Promise<CaptureReading> {
    try {
      const reading = await this.readForeground<(ScreenItem | { failure: OcrCaptureFailure }) &
        Pick<CaptureReading, 'report' | 'reportImage'>>(point, 'scan-detailed', trigger, refine)
      if (!reading) return { failure: 'capture-unavailable' }
      const { report, reportImage, ...result } = reading
      return 'failure' in result ? { failure: result.failure, report, reportImage }
        : { item: this.dipItem(result), report, reportImage }
    } catch (error) {
      const failure = error instanceof CaptureError ? error.failure : 'capture-helper-error'
      if (failure !== 'capture-busy' && failure !== 'focus-changed') this.reportError(String(error))
      return { failure }
    }
  }

  async readItemWithRetry (point: Point, trigger: number) {
    clearTimeout(this.reportImageTimer)
    this.reportImages = undefined
    const target = this.current
    const first = await this.readItemDetailed(point, trigger)
    const stillHovering = () => {
      const cursor = screen.getCursorScreenPoint()
      return target && this.current?.handle === target.handle && this.current.pid === target.pid &&
        Math.abs(cursor.x - point.x) <= 2 && Math.abs(cursor.y - point.y) <= 2
    }
    let retry: CaptureReading | undefined
    const interrupted = first.failure === 'pointer-outside' || first.failure === 'focus-changed'
    if (!interrupted && shouldRereadScreen(first.item, this.needsUniqueReread) && stillHovering()) {
      // The stream can still be painting the tooltip after the details key is released.
      await delay(first.failure === 'no-tooltip' || first.failure === 'no-text' ? 180 : 75)
      if (stillHovering()) {
        const second = await this.readItemDetailed(point, first.item ? trigger : undefined, true)
        if (stillHovering()) retry = second
      }
    }
    if (this.reportImagesEnabled && target && this.current?.handle === target.handle && this.current.pid === target.pid &&
        (first.reportImage || retry?.reportImage)) {
      this.reportImages = { id: randomUUID(), first: first.reportImage, retry: retry?.reportImage }
      this.reportImageTimer = setTimeout(() => { this.reportImages = undefined }, 120_000).unref()
    }
    return {
      first: first.item, retry: retry?.item,
      missingOcrModifier: repeatedMissingUniqueMod(first.item, retry?.item, this.needsUniqueReread),
      captureFailure: first.item || retry?.item ? undefined
        : first.failure === 'capture-timeout' ? first.failure : retry?.failure ?? first.failure,
      scan: first.report, retryScan: retry?.report, captureId: this.reportImages?.id
    }
  }

  readText (point: Point) {
    return this.readForeground<string[]>(point, 'text')
  }

  async sendChat (text: string, submit: boolean, trigger: number): Promise<ChatStatus> {
    const target = this.current
    if (!target || !this.isTarget(target)) return 'focus'
    return await this.request<ChatStatus>(target, { mode: 'chat', text, submit, trigger }) ?? 'input'
  }

  private takePending () {
    const request = this.pending
    if (request) {
      clearTimeout(request.timeout)
      this.pending = undefined
    }
    return request
  }

  private async readForeground<T> (point: Point, mode: ScanMode, trigger?: number, refine?: true): Promise<T | undefined> {
    const target = this.current
    if (!target || !this.isTarget(target)) {
      if (mode === 'scan-detailed') throw new CaptureError('focus-changed', 'La fenêtre du jeu a perdu le focus.')
      return
    }
    const { x, y } = screen.dipToScreenPoint(point)
    return this.request<T>(target, { mode, x, y, trigger, refine, advancedMods: trigger == null ? undefined : true,
      reportImage: mode === 'scan-detailed' && this.reportImagesEnabled ? true : undefined })
  }

  private async request<T> (target: Foreground, payload: BridgeRequest): Promise<T | undefined> {
    const child = this.worker
    if (!child || !child.stdin.writable) {
      if (payload.mode === 'scan-detailed') {
        throw new CaptureError('capture-helper-unavailable', 'Le service de lecture est indisponible.')
      }
      return
    }
    if (this.pending) {
      if (payload.mode === 'scan-detailed') {
        throw new CaptureError('capture-busy', 'Le service de lecture traite déjà une requête.')
      }
      return
    }
    const id = ++this.nextId
    const result = await new Promise<unknown>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.takePending()?.reject(new CaptureError('capture-timeout', 'Le service Boosteroid n’a pas répondu à temps.'))
        child.kill()
      }, payload.mode === 'chat' ? 9000 : 6000)
      this.pending = { id, timeout, resolve, reject, advancedMods: 'advancedMods' in payload ? payload.advancedMods : undefined }
      child.stdin.write(JSON.stringify({ id, handle: target.handle, pid: target.pid, ...payload }) + '\n', (error) => {
        if (error && this.pending?.id === id) this.takePending()?.reject(error)
      })
    })
    return result as T | undefined
  }

  async focus (handle: string) {
    await run(this.helper, ['--focus', handle, String(process.pid)], { windowsHide: true, timeout: 1500 })
  }
}
