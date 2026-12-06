import type { ScreenItem } from '../../../ipc/types'
import { isStashQualityList } from '../../../ipc/screen-reading'

type UniqueModifiers = Array<[string, ReadonlyArray<readonly [string, readonly [number, number] | null]>]>
type UniqueRereadHint = { item: string; ref: string; canRollZero: boolean }
export type UniqueRereadCheck = (item: ScreenItem) => UniqueRereadHint | undefined

export function shouldRereadScreen (item: ScreenItem | null | undefined, check?: UniqueRereadCheck) {
  return !item || (!isStashQualityList(item) && Boolean(item.retrySuggested || check?.(item)))
}

const heading = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '')
// Ignore rolls, signs and punctuation. This check asks for a reread only.
const label = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '')

export function uniqueRereadCheck (items: UniqueModifiers): UniqueRereadCheck {
  const index = new Map<string, Map<string, UniqueRereadHint>>()
  for (const [identifier, mods] of items) {
    const [title, base] = identifier.split('\0')
    if (!title || !base) continue
    const labels = new Map<string, UniqueRereadHint>()
    for (const [ref, range] of mods) {
      const shape = label(ref)
      if (shape.length >= 10) {
        // A zero roll can be invisible even when the tooltip is read correctly.
        labels.set(shape, { item: identifier, ref, canRollZero: !range || (range[0] <= 0 && range[1] >= 0) })
      }
    }
    if (labels.size >= 3) index.set(heading(title) + '\0' + heading(base), labels)
  }

  return (item: ScreenItem) => {
    if (item.kind !== 'unique' || item.foulbornLines?.some(Boolean)) return
    const titles = [item.title, item.alternateTitle, item.targetedTitle].filter(Boolean) as string[]
    const bases = [item.baseType, item.alternateBaseType].filter(Boolean) as string[]
    if (titles.some(title => /^foulborn\b/i.test(title))) return
    const matches = new Set(titles.flatMap(title => bases.map(base => index.get(heading(title) + '\0' + heading(base))))
      .filter((entry): entry is Map<string, UniqueRereadHint> => Boolean(entry)))
    if (matches.size !== 1) return
    const expected = matches.values().next().value!
    const read = new Set([...item.lines, ...item.alternateLines ?? [], ...item.targetedLines ?? []]
      .filter(Boolean).map(line => label(line!)))
    const missing = [...expected].filter(([shape]) => !read.has(shape))
    // Variable, legacy and special variants may omit several catalogue mods.
    // Require multiple matching modifiers before requesting one extra scan.
    if (missing.length === 1) return missing[0][1]
  }
}

export function repeatedMissingUniqueMod (first?: ScreenItem, second?: ScreenItem, check?: UniqueRereadCheck) {
  if (!first || !second || !check) return
  const before = check(first)
  const after = check(second)
  if (before && after && !before.canRollZero && !after.canRollZero &&
      before.item === after.item && before.ref === after.ref) return after.ref
}
