import type { ScreenItem } from './types'

export function isStashQualityList (frame: ScreenItem | null | undefined) {
  if (frame?.kind !== 'other' || frame.baseType) return false
  const rows = [...frame.lines, ...frame.alternateLines ?? [], ...frame.targetedLines ?? []]
  const ranges = new Set(rows.flatMap(line => {
    const match = /^quality\s*:?[ \t]*(6\s*[-–]\s*10|11\s*[-–]\s*15|16\s*[-–]\s*19)%$/i.exec(line?.trim() ?? '')
    return match ? [match[1].replace(/\s/g, '').replace('–', '-')] : []
  }))
  return ranges.size >= 2
}
