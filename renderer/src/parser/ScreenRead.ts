import type { ScreenItem } from '@ipc/types'
import { distance } from 'fastest-levenshtein'
import { err } from 'neverthrow'
import { parseClipboard } from './Parser'
import type { ParsedItem } from './ParsedItem'
import { screenItemText } from './ScreenItem'
export { isStashQualityList } from '@ipc/screen-reading'

function keys (...titles: Array<string | null | undefined>) {
  return titles.map(key)
    .filter(key => key.length >= 3)
}

function key (text: string | null | undefined) {
  return text?.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '') ?? ''
}

function overlappingTooltips (first: NonNullable<ScreenItem['tooltipBounds']>, retry: NonNullable<ScreenItem['tooltipBounds']>) {
  const width = Math.min(first.x + first.width, retry.x + retry.width) - Math.max(first.x, retry.x)
  const height = Math.min(first.y + first.height, retry.y + retry.height) - Math.max(first.y, retry.y)
  return width >= 0.7 * Math.min(first.width, retry.width) && height >= 0.7 * Math.min(first.height, retry.height)
}

function sameTooltip (first: ScreenItem, retry: ScreenItem) {
  if (first.kind !== retry.kind && ![first.kind, retry.kind].includes('other')) return false
  if (first.tooltipBounds && retry.tooltipBounds && !overlappingTooltips(first.tooltipBounds, retry.tooltipBounds)) return false
  const firstBase = keys(first.baseType, first.alternateBaseType)
  const retryBase = keys(retry.baseType, retry.alternateBaseType)
  if (firstBase.length && retryBase.length && !firstBase.some(base => retryBase.includes(base))) return false
  const firstTitles = keys(first.title, first.alternateTitle, first.targetedTitle)
  const retryTitles = keys(retry.title, retry.alternateTitle, retry.targetedTitle)
  return firstTitles.some(title => retryTitles.some(other =>
    title === other || (title.length >= 12 && distance(title, other) <= 1)))
}

const numericFields = ['quality', 'gemLevel', 'itemLevel', 'armourAR', 'armourEV', 'armourES', 'armourWARD', 'armourBLOCK',
  'weaponAS', 'weaponCRIT', 'weaponPHYSICAL', 'weaponELEMENTAL', 'memoryStrands', 'mapTier', 'areaLevel',
  'areaItemQuantity', 'areaItemRarity', 'areaPackSize'] as const
const itemFlags = ['isCorrupted', 'isFractured', 'isMirrored', 'isSplit', 'isSynthesised', 'isUnidentified',
  'isVeiled', 'isFoulborn', 'isVestigial'] as const

function conflictingFacts (first: ParsedItem, retry: ParsedItem) {
  if (first.info.refName !== retry.info.refName || first.rarity !== retry.rarity) return true
  if (numericFields.some(key => first[key] != null && first[key] !== retry[key])) return true
  if (first.stackSize && (first.stackSize.value !== retry.stackSize?.value ||
      first.stackSize.max !== retry.stackSize?.max)) return true
  if (itemFlags.some(flag => first[flag] && !retry[flag]) ||
      first.influences.some(influence => !retry.influences.includes(influence))) return true
  if (first.sockets && (first.sockets.linked !== retry.sockets?.linked ||
      (first.sockets.white != null && first.sockets.white !== retry.sockets?.white))) return true
  return first.statsByType.some(original => {
    const recorded = original.sources.filter(source => !source.stat.screenUncertain)
    if (!recorded.length) return false
    const fresh = retry.statsByType.find(stat => stat.type === original.type && stat.stat.ref === original.stat.ref)
    const reread = fresh?.sources.filter(source => !source.stat.screenUncertain) ?? []
    for (const source of recorded) {
      const info = source.modifier.info
      const index = reread.findIndex(candidate => candidate.stat.roll?.value === source.stat.roll?.value &&
        (info.tier == null || info.tier === candidate.modifier.info.tier) &&
        (info.rank == null || info.rank === candidate.modifier.info.rank) &&
        (info.mechanic == null || info.mechanic === candidate.modifier.info.mechanic))
      if (index === -1) return true
      reread.splice(index, 1)
    }
    return false
  })
}

function quality (item: ParsedItem) {
  const stats = item.newMods.flatMap(modifier => modifier.stats)
  return 2 * numericFields.filter(key => item[key] != null).length + (item.stackSize ? 3 : 0) +
    stats.filter(stat => !stat.screenUncertain).length - item.unknownModifiers.length
}

function flagConflictingRolls (first: ScreenItem, retry: ScreenItem, before: ParsedItem, after: ParsedItem) {
  // A matching title alone can belong to a different item in a comparison panel.
  if (!first.tooltipBounds || !retry.tooltipBounds || first.kind !== retry.kind ||
      !['rare', 'magic', 'unique'].includes(first.kind) || key(first.title) !== key(retry.title) ||
      before.info.refName !== after.info.refName || before.rarity !== after.rarity ||
      !keys(first.baseType, first.alternateBaseType).some(base =>
        keys(retry.baseType, retry.alternateBaseType).includes(base))) return
  let anchors = 0
  const disputes = []
  for (const stat of before.statsByType) {
    if (stat.sources.length !== 1) continue
    const original = stat.sources[0]
    const other = after.statsByType.find(row => row.type === stat.type && row.stat.ref === stat.stat.ref)
    if (other?.sources.length !== 1) continue
    const fresh = other.sources[0]
    if (!original.stat.roll || !fresh.stat.roll || original.stat.screenUncertain || fresh.stat.screenUncertain ||
        original.modifier.info.mechanic !== fresh.modifier.info.mechanic) continue
    if (original.stat.roll.value === fresh.stat.roll.value) anchors++
    else disputes.push(original.stat)
  }
  if (anchors >= 2) for (const stat of disputes) stat.screenUncertain = true
}

function complementaryReading (first: ScreenItem, retry: ScreenItem, firstItem: ParsedItem, retryItem: ParsedItem) {
  // Both reads must come from the same screen region, with an exact title
  // and the same layout. A second panel may have the same title and base.
  if (!first.tooltipBounds || !retry.tooltipBounds || first.kind !== retry.kind ||
      !['rare', 'magic', 'unique'].includes(first.kind) || key(first.title) !== key(retry.title) ||
      key(first.title).length < 5 || (first.kind === 'rare' && key(first.title) === key(first.baseType)) ||
      first.lines.length !== retry.lines.length || first.linesBeforeRequirements !== retry.linesBeforeRequirements) return
  const unreadable = (item: ParsedItem) => new Set(item.unknownModifiers.map(mod => key(mod.text)))
  const firstUnknown = unreadable(firstItem)
  const retryUnknown = unreadable(retryItem)
  const rowKeys = first.lines.map(key)
  const anchors = rowKeys.flatMap((text, index) => text.length >= 7 && /\d/.test(text) &&
    rowKeys.indexOf(text) === rowKeys.lastIndexOf(text) && key(retry.lines[index]) === text &&
    !firstUnknown.has(text) && !retryUnknown.has(text) ? [index] : [])
  if (anchors.length < 2) return
  const fields = ['alternateLines', 'targetedLines', 'foregroundLines'] as const
  const rowFlags = ['sectionStarts', 'fracturedLines', 'foulbornLines', 'paleBlueLines'] as const
  const rows = { ...first, lines: [...first.lines] }
  for (const field of fields) rows[field] = Array.from({ length: first.lines.length }, (_, i) => first[field]?.[i] ?? null)
  let changed = false
  for (let i = anchors[0] + 1; i < anchors.at(-1)!; i++) {
    const unread = rowKeys[i] ? firstUnknown.has(rowKeys[i]) : fields.every(field => !first[field]?.[i])
    const read = retry.lines[i]
    if (!unread || !read || key(read) === rowKeys[i] || retryUnknown.has(key(read)) ||
        !/\d/.test(read) || rowFlags.some(field => Boolean(first[field]?.[i]) !== Boolean(retry[field]?.[i]))) continue
    rows.lines[i] = read
    for (const field of fields) rows[field]![i] = retry[field]?.[i] ?? null
    changed = true
  }
  return changed ? rows : undefined
}

export function parseScreenRead (first: ScreenItem | null, retry?: ScreenItem) {
  const raw = first ? screenItemText(first) : ''
  const initial = { raw, parsed: raw ? parseClipboard(raw, true) : err<ParsedItem, string>('item.parse_error'), selected: first }
  return supplementScreenRead(initial, retry)
}

export function supplementScreenRead (
  initial: { raw: string, parsed: ReturnType<typeof parseClipboard>, selected: ScreenItem | null }, retry?: ScreenItem
) {
  const first = initial.selected
  if (!retry || (first && !sameTooltip(first, retry))) return initial
  const retryText = screenItemText(retry)
  if (!retryText) return initial
  const parsed = parseClipboard(retryText, true)
  if (parsed.isErr()) return initial
  if (first && initial.parsed.isOk()) {
    const before = initial.parsed.value
    if (!conflictingFacts(before, parsed.value) && quality(parsed.value) > quality(before)) {
      return { raw: retryText, parsed, selected: retry }
    }
    const combined = complementaryReading(first, retry, before, parsed.value)
    if (combined) {
      const mergedText = screenItemText(combined)
      const merged = parseClipboard(mergedText, true)
      if (merged.isOk() && !conflictingFacts(before, merged.value) && !conflictingFacts(parsed.value, merged.value) &&
          quality(merged.value) > Math.max(quality(before), quality(parsed.value))) {
        return { raw: mergedText, parsed: merged, selected: first }
      }
    }
    flagConflictingRolls(first, retry, before, parsed.value)
    return initial
  }
  return { raw: retryText, parsed, selected: retry }
}
