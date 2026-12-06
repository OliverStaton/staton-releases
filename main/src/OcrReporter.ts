import { createHash, randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { OcrCaptureFailure, OcrFailureReport, OcrReportDelivery, OcrReportImage, OcrScanDiagnostic } from '../../ipc/types'

const sentryDsn = /^https:\/\/([0-9a-f]{32})@(o\d+\.ingest(?:\.[a-z]{2,8})?\.sentry\.io)\/(\d+)\/?$/i
const knownErrors = new Set(['item.screen_read_error', 'item.parse_error', 'item.unknown'])
const knownKinds = new Set(['currency', 'unique', 'rare', 'magic', 'gem', 'viscera', 'other'])
const captureFailures = new Set<OcrCaptureFailure>([
  'focus-changed', 'pointer-outside', 'no-text', 'no-tooltip', 'capture-unavailable',
  'capture-helper-unavailable', 'capture-busy', 'capture-timeout', 'capture-helper-error'
])
const diagnosticStages = new Set(['capture', 'tooltip', 'ocr', 'title', 'catalogue', 'parser', 'modifiers'])
const modifierFailures = new Set<OcrFailureReport['modifierFailure']>([
  'unrecognized-modifiers', 'uncertain-values', 'mixed-modifiers', 'suspected-missing-modifier'
])
const reportWindowMs = 10 * 60 * 1000
const reportsPerWindow = 10
const maxRows = 40
const cropFilename = 'staton-tooltip-screenshot.jpg'

function cleanText (text: unknown) {
  return typeof text === 'string'
    ? text.slice(0, 640).replace(/[\x00-\x1F\x7F]/g, ' ')
      .replace(/(?:https?:\/\/|www\.)\S+|\b[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi, '[redacted]')
      .trim().slice(0, 200)
    : ''
}

function cleanLines (lines: unknown) {
  // A blank OCR reading still occupies a row in the parallel readings.
  return Array.isArray(lines) ? lines.slice(0, maxRows).map(cleanText) : []
}

function boundedInt (value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined
}

function cleanFrame (frame: OcrFailureReport['screen'] | undefined) {
  if (!frame || !knownKinds.has(frame.kind)) return
  const flags = (value: unknown) => Array.isArray(value) ? value.slice(0, maxRows).map(flag => flag === true) : undefined
  return {
    kind: frame.kind, title: cleanText(frame.title), baseType: cleanText(frame.baseType),
    alternateTitle: cleanText(frame.alternateTitle) || undefined,
    targetedTitle: cleanText(frame.targetedTitle) || undefined,
    alternateBaseType: cleanText(frame.alternateBaseType) || undefined,
    lines: cleanLines(frame.lines), alternateLines: cleanLines(frame.alternateLines),
    targetedLines: Array.isArray(frame.targetedLines) ? cleanLines(frame.targetedLines) : undefined,
    foregroundLines: Array.isArray(frame.foregroundLines) ? frame.foregroundLines.slice(0, maxRows)
      .map(line => typeof line === 'string' ? cleanText(line) : null) : undefined,
    linesBeforeRequirements: boundedInt(frame.linesBeforeRequirements, 0, maxRows),
    sectionStarts: flags(frame.sectionStarts), paleBlueLines: flags(frame.paleBlueLines),
    fracturedLines: flags(frame.fracturedLines), foulbornLines: flags(frame.foulbornLines),
    ...(Array.isArray(frame.lines) && frame.lines.length > maxRows ? { totalRows: frame.lines.length } : {})
  }
}

function cleanScan (scan?: OcrScanDiagnostic) {
  if (!scan) return
  const frameWidth = boundedInt(scan.frameWidth, 1, 16384)
  const frameHeight = boundedInt(scan.frameHeight, 1, 16384)
  if (!frameWidth || !frameHeight) return
  const x = boundedInt(scan.candidate?.x, 0, frameWidth - 1)
  const y = boundedInt(scan.candidate?.y, 0, frameHeight - 1)
  const width = x === undefined ? undefined : boundedInt(scan.candidate?.width, 1, frameWidth - x)
  const height = y === undefined ? undefined : boundedInt(scan.candidate?.height, 1, frameHeight - y)
  return {
    frameWidth, frameHeight,
    pointerX: boundedInt(scan.pointerX, 0, frameWidth - 1),
    pointerY: boundedInt(scan.pointerY, 0, frameHeight - 1),
    titleBands: boundedInt(scan.titleBands, 0, 10000),
    cropRows: boundedInt(scan.cropRows, 0, 10000),
    fullRows: boundedInt(scan.fullRows, 0, 10000),
    retryRows: boundedInt(scan.retryRows, 0, 10000),
    contrastRows: boundedInt(scan.contrastRows, 0, 10000),
    candidate: width && height ? { x, y, width, height } : undefined
  }
}

function cleanImage (image?: OcrReportImage) {
  if (!image || typeof image.jpeg !== 'string' || image.jpeg.length > 900_000 || image.jpeg.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(image.jpeg)) return
  const width = boundedInt(image.width, 24, 1600)
  const height = boundedInt(image.height, 24, 1600)
  if (!width || !height) return
  const bytes = Buffer.from(image.jpeg, 'base64')
  if (bytes.length < 12 || bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return
  let offset = 2
  while (offset + 4 <= bytes.length && bytes[offset++] === 0xff) {
    while (bytes[offset] === 0xff) offset++
    const marker = bytes[offset++]
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) return
    const length = bytes.readUInt16BE(offset)
    if (length < 2 || offset + length > bytes.length) return
    if (marker === 0xc0 || marker === 0xc2) {
      if (length >= 8 && bytes.readUInt16BE(offset + 3) === height && bytes.readUInt16BE(offset + 5) === width) {
        return { bytes, metadata: { filename: cropFilename, width, height,
          kind: image.kind === 'tooltip' || image.kind === 'near-cursor' ? image.kind : undefined,
          pointerX: boundedInt(image.pointerX, 0, width - 1), pointerY: boundedInt(image.pointerY, 0, height - 1) } }
      }
      return
    }
    offset += length
  }
}

function retryAfterMs (response: Response, now: number) {
  let delay = 0
  const limits = response.headers.get('x-sentry-rate-limits') ?? ''
  for (const limit of limits.split(',')) {
    const [seconds, scopes] = limit.trim().split(':')
    if (scopes != null && (!scopes || scopes.split(';').some(scope => scope === 'error' || scope === 'default'))) {
      const duration = Number(seconds)
      if (Number.isFinite(duration) && duration > 0) delay = Math.max(delay, duration * 1000)
    }
  }
  if (response.status !== 429) return delay
  const retryAfter = response.headers.get('retry-after')
  if (!retryAfter) return delay || 60_000
  const seconds = Number(retryAfter)
  const hintedDelay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(retryAfter) - now
  return Math.max(delay, Number.isFinite(hintedDelay) && hintedDelay > 0 ? hintedDelay : 60_000)
}

export function createOcrReporter (dsn: unknown, version: string, transport = fetch, now = Date.now, wait = delay) {
  const match = typeof dsn === 'string' && sentryDsn.exec(dsn)
  if (!match) return
  const [, publicKey, host, project] = match
  const recent = new Map<string, { started: number; delivery: Promise<OcrReportDelivery> }>()
  let rateLimitedUntil = 0

  return async (report: OcrFailureReport, manual = false, attachment?: OcrReportImage): Promise<OcrReportDelivery> => {
    if (!report || (!knownErrors.has(report.error) &&
      !(report.error === 'item.unknown_modifiers' && report.stage === 'modifiers' && report.screen))) return 'failed'
    const { error } = report
    const frame = cleanFrame(report.screen)
    const kind = frame?.kind ?? 'unread'
    const scan = cleanScan(report.scan)
    const retryScan = cleanScan(report.retryScan)
    const otherFrame = cleanFrame(report.otherFrame)
    const crop = cleanImage(attachment)
    const failure = report.captureFailure && captureFailures.has(report.captureFailure) ? report.captureFailure : undefined
    const stage = report.stage && diagnosticStages.has(report.stage) ? report.stage : undefined
    const reportedItem = manual ? cleanText(report.reportedItem) || undefined : undefined
    const unreadableModifiers = stage === 'modifiers' && Array.isArray(report.unreadableModifiers)
      ? [...new Set(report.unreadableModifiers.slice(0, 8).map(cleanText).filter(Boolean))] : undefined
    const symptom = stage === 'modifiers'
      ? (modifierFailures.has(report.modifierFailure) ? report.modifierFailure : 'unrecognized-modifiers')
      : failure ?? stage ?? 'unknown-stage'
    const base = stage === 'modifiers' && frame
      ? (frame.baseType || (kind === 'unique' ? frame.title : '')).normalize('NFKD')
        .toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 64)
      : ''
    const time = now()
    for (const [key, entry] of recent) {
      if (time - entry.started >= reportWindowMs) recent.delete(key)
    }

    const key = JSON.stringify([manual, error, kind, symptom, frame?.title, frame?.baseType,
      frame?.lines, frame?.alternateLines, reportedItem, unreadableModifiers, Boolean(scan?.candidate || retryScan?.candidate),
      crop ? (manual ? createHash('sha256').update(crop.bytes).digest('hex') : true) : false]).toLowerCase()
    const previous = recent.get(key)
    if (previous) {
      const status = await previous.delivery
      return status === 'sent' ? 'already-sent' : status
    }
    if (time < rateLimitedUntil || recent.size >= reportsPerWindow) return 'rate-limited'

    const id = randomUUID().replaceAll('-', '')
    const event = [
      { event_id: id, dsn: `https://${publicKey}@${host}/${project}` },
      { type: 'event' },
      {
        event_id: id,
        timestamp: new Date(time).toISOString(),
        platform: 'javascript',
        release: `staton-poe-trade@${version}`,
        message: `Staton OCR: ${error}`,
        level: 'error',
        fingerprint: ['staton-ocr', error, kind, symptom, ...(base ? [base] : [])],
        tags: { ocr_error: error, item_kind: kind, capture_failure: failure, ocr_stage: stage,
          ocr_symptom: symptom, item_base: base || undefined, report_source: manual ? 'manual' : 'automatic' },
        user: { ip_address: null },
        extra: { schemaVersion: 2, ...frame, otherFrame, scan, retryScan,
          selectedRetry: report.selectedRetry === true ? true : undefined, crop: crop?.metadata,
          captureFailure: failure, stage, reportedItem, unreadableModifiers }
      }
    ].map(row => JSON.stringify(row)).join('\n')
    const envelope = crop ? Uint8Array.from(Buffer.concat([
      Buffer.from(event + '\n' + JSON.stringify({ type: 'attachment', attachment_type: 'event.attachment',
        filename: cropFilename, content_type: 'image/jpg', length: crop.bytes.length }) + '\n'),
      crop.bytes
    ])) : event

    const delivery = (async (): Promise<OcrReportDelivery> => {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (now() < rateLimitedUntil) return 'rate-limited'
        try {
          const response = await transport(`https://${host}/api/${project}/envelope/`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-sentry-envelope' },
            body: envelope,
            signal: AbortSignal.timeout(5000),
            redirect: 'error',
            credentials: 'omit'
          })
          const received = now()
          const cooldown = retryAfterMs(response, received)
          if (cooldown > 0) rateLimitedUntil = Math.max(rateLimitedUntil, received + cooldown)
          void response.body?.cancel().catch(() => {})
          if (response.status === 429) return 'rate-limited'
          if (response.ok) return 'sent'
          if (response.status < 500 && response.status !== 408) return 'failed'
        } catch {
          // A connection failure can be transient. Reuse the event ID on retry.
        }
        if (attempt === 0) await wait(750)
      }
      return 'failed'
    })()
    const entry = { started: time, delivery }
    recent.set(key, entry)
    const status = await delivery
    if (status !== 'sent' && recent.get(key) === entry) recent.delete(key)
    return status
  }
}
