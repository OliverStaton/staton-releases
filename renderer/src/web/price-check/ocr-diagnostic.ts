import type { OcrCaptureFailure, OcrDiagnosticStage, ScreenItem } from '@ipc/types'

export type { OcrReportImage } from '@ipc/types'

export function diagnoseOcr (
  frame: ScreenItem | null, failure: OcrCaptureFailure | undefined, serialized: string,
  result: 'error' | 'modifiers' | 'complete'
): OcrDiagnosticStage {
  if (!frame) {
    if (failure === 'no-text') return 'ocr'
    return failure === 'no-tooltip' ? 'tooltip' : 'capture'
  }
  if (result !== 'error') return result
  if (![frame.title, frame.alternateTitle, frame.targetedTitle].some(title => title?.trim())) return 'title'
  return serialized ? 'parser' : 'catalogue'
}
