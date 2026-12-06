import type { ParsedItem } from '@/parser'
import type { ModifierInfo } from '@/parser/advanced-mod-desc'
import { sumStatsByModType, type ModifierType } from '@/parser/modifiers'
import { tryParseTranslation } from '@/parser/stat-translations'
import { calculatedStatToFilter } from './create-stat-filters'

export interface ScreenCorrection {
  type: ModifierType
  original: string
  template: string
  value: string
  info?: ModifierInfo
}

export function correctionKey (stat: { type: ModifierType, text: string }) {
  return JSON.stringify([stat.type, stat.text])
}

export function makeScreenCorrection (item: ParsedItem, correction: ScreenCorrection) {
  if (!item.fromScreen) return
  const { type, template, value } = correction
  const numbers = template.match(/#/g)?.length ?? 0
  const normalized = value.trim().replace(',', '.')
  if (!template || numbers > 1 || (numbers === 1 && (!/^[+-]?\d+(?:\.\d+)?$/.test(normalized) ||
      Math.abs(Number(normalized)) > Number.MAX_SAFE_INTEGER))) return
  const text = template.replace(/[+-]?#/, placeholder =>
    /^[+-]/.test(normalized) ? normalized : placeholder.replace('#', normalized))
  const stat = tryParseTranslation({ string: text, unscalable: false }, type, item.category, true)
  if (!stat || ((numbers || stat.stat.trade.option) && !stat.roll)) return
  const info = correction.info ? { ...correction.info, rollIncr: undefined } : { type, tags: [] }
  const calculated = sumStatsByModType([{ info, stats: [stat] }])[0]
  if (!calculated) return
  const filter = calculatedStatToFilter(calculated, 0, item)
  filter.disabled = false
  return filter
}
