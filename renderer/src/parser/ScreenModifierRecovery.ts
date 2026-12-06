import { SCREEN_MOD_CONTEXT, SCREEN_TRADE_STATS, STATS_ITERATOR } from '@/assets/data'
import type { ScreenItemModEntries, ScreenRollRange } from '@/assets/data'
import { distance } from 'fastest-levenshtein'
import type { ItemCategory } from './meta'
import type { ModifierType } from './modifiers'
import { tryParseTranslation } from './stat-translations'

const key = (text: string) => text.toLowerCase().normalize('NFD').replace(/[^a-z#%]/g, '')
const thinGlyphs = (shape: string) => shape.replace(/[ilt]/g, 'i')
const number = /(?<![\p{L}\d])[+-]?\d+(?:\.\d+)?(?:\([+-]?\d+(?:\.\d+)?-[+-]?\d+(?:\.\d+)?\))?(?![\p{L}\d])/gu
const templateNumber = new RegExp('[+-]?#|' + number.source, 'gu')
const minLength = 28

export type ScreenModifierContext = ReadonlyMap<string, ScreenRollRange | null>

function itemContextIndex (items: ScreenItemModEntries): ReadonlyMap<string, ScreenModifierContext> {
  return new Map(items.map(([name, entries]) => [name, new Map(entries)]))
}

const emptyContext: ScreenModifierContext = new Map()
let contextSource: typeof SCREEN_MOD_CONTEXT
let uniqueMods = itemContextIndex([])
let baseMods = itemContextIndex([])
let affixProfiles = new Map<string, string>()
let affixPools = new Map<string, number[]>()
let affixRefs = new Map<string, number>()

export function screenModifierContext (base: string, unique?: string) {
  if (contextSource !== SCREEN_MOD_CONTEXT) {
    contextSource = SCREEN_MOD_CONTEXT
    uniqueMods = itemContextIndex(contextSource?.explicit ?? [])
    baseMods = itemContextIndex(contextSource?.implicit ?? [])
    affixProfiles = new Map(contextSource?.profiles)
    affixPools = new Map(contextSource?.affixes)
    affixRefs = new Map(contextSource?.references.map((ref, index) => [ref, index]))
  }
  return {
    explicit: unique ? uniqueMods.get(unique + '\0' + base) ?? emptyContext : emptyContext,
    implicit: baseMods.get(base) ?? emptyContext,
    affixProfile: affixProfiles.get(base)
  }
}

interface Entry {
  ref: string
  template: string
  shape: string
  rolled: boolean
}

interface NumberToken {
  text: string
  index: number
  percent: boolean
}

interface CompleteEntry extends Entry {
  tokens: NumberToken[]
}

function numberTokens (line: string, pattern: RegExp): NumberToken[] {
  return [...line.matchAll(pattern)].map(match => ({
    text: match[0],
    index: match.index!,
    percent: /^\s*%/.test(line.slice(match.index! + match[0].length))
  }))
}

const signature = (tokens: NumberToken[]) => tokens.map(token => token.percent ? '%' : '#').join('')
const observedValue = (token: NumberToken) => Number(token.text.split('(', 1)[0])
const unreadableRange = /(?<![\p{L}\d])[+-]?\d+(?:\.\d+)?\s*[-–—]\s*[+-]?\d+(?:\.\d+)?\)%?/gu
const withoutRoll = (shape: string) => shape.replace('#%', '').replace('#', '')
let entriesByType = new Map<string, Entry[]>()
let completeByType = new Map<string, Map<string, CompleteEntry[]>>()
let missingByType = new Map<string, Map<string, CompleteEntry[]>>()
let currentCatalogue: typeof STATS_ITERATOR | undefined
let currentSupplement: typeof SCREEN_TRADE_STATS | undefined

function catalogue (type: ModifierType): Entry[] {
  if (currentCatalogue !== STATS_ITERATOR || currentSupplement !== SCREEN_TRADE_STATS) {
    currentCatalogue = STATS_ITERATOR
    currentSupplement = SCREEN_TRADE_STATS
    entriesByType = new Map()
    completeByType = new Map()
    missingByType = new Map()
    const stats = [...STATS_ITERATOR('"trade":'), ...SCREEN_TRADE_STATS()]
    for (const stat of stats) {
      for (const { string } of stat.matchers) {
        const shape = key(string)
        if (/[\r\n]/.test(string) || string.length > 180) continue
        const rolled = shape.includes('#')
        const entry = { ref: stat.ref, template: string, shape, rolled }
        const tokens = numberTokens(string, templateNumber)
        const completeShape = key(string.replace(templateNumber, '#'))
        const complete = { ...entry, shape: completeShape, tokens }
        const numericSignature = signature(tokens)
        for (const type of Object.keys(stat.trade.ids)) {
          if (shape.length >= minLength && tokens.length <= 1 && !/\d/.test(string)) {
            const entries = entriesByType.get(type)
            if (entries) entries.push(entry)
            else entriesByType.set(type, [entry])
          }
          if (completeShape.replace(/[#%]/g, '').length < 10 || tokens.length > 4) continue
          let bySignature = completeByType.get(type)
          if (!bySignature) completeByType.set(type, bySignature = new Map())
          const bucket = numericSignature + ':' + completeShape.length
          const group = bySignature.get(bucket)
          if (group) group.push(complete)
          else bySignature.set(bucket, [complete])
          if (rolled && tokens.length === 1) {
            let byLabel = missingByType.get(type)
            if (!byLabel) missingByType.set(type, byLabel = new Map())
            const label = withoutRoll(completeShape)
            const missing = byLabel.get(label)
            if (missing) missing.push(complete)
            else byLabel.set(label, [complete])
          }
        }
      }
    }
  }
  return entriesByType.get(type) ?? []
}

function matchFragment (input: string, target: string, hasRoll: boolean, expected: boolean): 'whole' | 'partial' | undefined {
  const edits = input.length >= 40 || (expected && input.length >= 32) ? 2 : 1
  if (Math.abs(input.length - target.length) <= edits && distance(input, target) <= edits) return 'whole'
  if (hasRoll && input.length >= 32 && input === target.slice(1, -1)) return 'whole'
  if (input.length >= target.length || input.length < target.length / 2) return
  if (hasRoll) return distance(input, target.slice(0, input.length)) <= edits ? 'partial' : undefined
  if (target.includes(input)) return 'partial'
  for (let offset = 0; offset <= target.length - input.length; offset++) {
    if (distance(input, target.slice(offset, offset + input.length)) <= edits) return 'partial'
  }
}

export interface RecoveredScreenMod {
  ref: string
  text: string
  ids: string[]
  missingRoll: boolean
  needsConfirmation?: boolean
}

function recoverLongScreenMod (
  line: string, type: ModifierType, category: ItemCategory | undefined, expected: ScreenModifierContext
): RecoveredScreenMod | undefined {
  const numbers = line.match(number) ?? []
  if (numbers.length > 1 || line.includes('#')) return
  const shape = key(line.replace(number, '#'))
  if (shape.length < minLength) return
  const anchors = shape.match(/.{8}/g) ?? []
  const whole = new Map<string, RecoveredScreenMod>()
  const contextual = new Map<string, RecoveredScreenMod>()
  const fragments = new Map<string, RecoveredScreenMod | undefined>()
  for (const entry of catalogue(type)) {
    if (numbers.length && (!entry.rolled || shape.includes('#%') !== entry.shape.includes('#%'))) continue
    const target = numbers.length ? entry.shape : withoutRoll(entry.shape)
    if (!anchors.some(anchor => target.includes(anchor))) continue
    const contextualEntry = expected.has(entry.ref)
    const matches = matchFragment(shape, target, numbers.length > 0, contextualEntry)
    if (!matches) continue
    const roll = numbers[0]
    const text = roll ? entry.template.replace(/[+-]?#/, placeholder =>
      /^[+-]/.test(roll) ? roll : placeholder.replace('#', roll)) : entry.template
    const resolved = tryParseTranslation({ string: text, unscalable: false }, type, category, true)
    const ids = resolved?.stat.trade.ids[type]
    if (!resolved || !ids?.length || (roll && !resolved.roll)) continue
    const identity = JSON.stringify([ids, Boolean(roll && resolved?.translation.negate)])
    const candidate = { ref: resolved.stat.ref, text, ids, missingRoll: entry.rolled && !roll }
    if (matches === 'whole') {
      whole.set(identity, candidate)
      if (whole.size > 1) return
    } else {
      const coverage = shape.length / target.length
      if (coverage >= 0.56 && contextualEntry) contextual.set(identity, candidate)
      // A looser fragment can rule out a completion even when it is too short
      // to be accepted as a candidate on its own.
      if (coverage >= 0.78 || !fragments.has(identity)) {
        fragments.set(identity, coverage >= 0.78 ? candidate : undefined)
      }
    }
  }
  const plausible = whole.size ? whole : contextual.size ? contextual : fragments
  return plausible.size === 1 ? plausible.values().next().value : undefined
}

function restoreRolls (entry: CompleteEntry, reading: NumberToken[]) {
  let text = ''
  let start = 0
  for (const [index, token] of entry.tokens.entries()) {
    const other = reading[index]
    const slot = token.text.includes('#')
    if (!slot && observedValue(token) !== observedValue(other)) return
    // Require a read minus sign. A plus on a canonical additive stat is optional.
    if (slot && token.text.startsWith('-') && !other.text.startsWith('-')) return
    text += entry.template.slice(start, token.index) + (slot ? other.text : token.text)
    start = token.index + token.text.length
  }
  return text + entry.template.slice(start)
}

export function recoverScreenMod (
  line: string, type: ModifierType, category: ItemCategory | undefined, expected: ScreenModifierContext,
  followsHeading = false, affixProfile?: string
): RecoveredScreenMod | undefined {
  if (line.includes('#') || line.length > 200) return
  const long = recoverLongScreenMod(line, type, category, expected)
  if (long) return long

  const reading = numberTokens(line, number)
  const shape = key(line.replace(number, '#'))
  if (shape.replace(/[#%]/g, '').length < 10) return
  catalogue(type)
  const group = completeByType.get(type)
  const numericSignature = signature(reading)
  const candidates = [-2, -1, 0, 1, 2].flatMap(offset =>
    group?.get(numericSignature + ':' + (shape.length + offset)) ?? [])
  const affixType = type === 'fractured' ? 'explicit' : type
  const baseAffixes = affixProfile && affixPools.get(affixProfile + '\0' + affixType)
  const classAffixes = category && affixPools.get(category + '\0' + affixType)
  let best: { edits: number, contextRank: number, mod: RecoveredScreenMod } | undefined
  let tied = false
  for (const entry of candidates) {
    const contextual = expected.has(entry.ref)
    // Short stat names can be repaired from corroborated passes. Text-only
    // stats without a readable number require context or the older long matcher.
    if (!reading.length && !contextual) continue
    const maxEdits = contextual && (shape.length >= 26 ||
      (shape.length >= 12 && thinGlyphs(shape) === thinGlyphs(entry.shape))) ? 2 : 1
    if (Math.abs(shape.length - entry.shape.length) > maxEdits) continue
    const edits = distance(shape, entry.shape)
    if (edits > maxEdits || (best && edits > best.edits)) continue
    const text = restoreRolls(entry, reading)
    if (!text) continue
    const resolved = tryParseTranslation({ string: text, unscalable: false }, type, category, true)
    const ids = resolved?.stat.trade.ids[type]
    if (!resolved || !ids?.length || resolved.stat.ref !== entry.ref || (entry.rolled && !resolved.roll)) continue
    const mod = { ref: entry.ref, text, ids, missingRoll: false, needsConfirmation: !contextual }
    const ref = affixRefs.get(entry.ref)
    const contextRank = contextual ? 3 : ref === undefined ? 0 :
      baseAffixes && baseAffixes.includes(ref) ? 2 : classAffixes?.includes(ref) ? 1 : 0
    if (!best || edits < best.edits || (edits === best.edits && contextRank > best.contextRank)) {
      best = { edits, contextRank, mod }
      tied = false
    } else if (contextRank === best.contextRank && ids.join() !== best.mod.ids.join()) {
      tied = true
    }
  }
  if (tied || best) return tied ? undefined : best?.mod

  // With a reliable heading or known item, an intact label can still
  // identify the stat when its number was lost or fused with a range.
  const label = line.replace(unreadableRange, '')
  if (/\d/.test(label)) return
  let missing: RecoveredScreenMod | undefined
  for (const entry of missingByType.get(type)?.get(key(label)) ?? []) {
    if (!followsHeading && !expected.has(entry.ref)) continue
    const resolved = tryParseTranslation({ string: entry.template, unscalable: false }, type, category, true)
    const ids = resolved?.stat.trade.ids[type]
    if (!ids?.length || resolved?.stat.ref !== entry.ref || resolved.stat.trade.option || resolved.roll) continue
    if (missing && ids.join() !== missing.ids.join()) return
    missing = { ref: entry.ref, text: entry.template, ids, missingRoll: true }
  }
  return missing
}

export function outsideScreenModRange (
  mod: RecoveredScreenMod, type: ModifierType, category: ItemCategory | undefined, context: ScreenModifierContext
): boolean {
  const range = context.get(mod.ref)
  if (!range || mod.missingRoll) return false
  const value = tryParseTranslation({ string: mod.text, unscalable: false }, type, category, true)?.roll?.value
  return value != null && (value < range[0] || value > range[1])
}

export function looksLikeSameScreenMod (known: string, reading: string): boolean {
  const left = key(known.replace(number, '#'))
  const right = key(reading.replace(number, '#'))
  const leftNumber = numberTokens(known, number)
  const rightNumber = numberTokens(reading, number)
  return right.length >= 10 && leftNumber.length > 0 && signature(leftNumber) === signature(rightNumber) &&
    Math.abs(left.length - right.length) <= 2 && distance(left, right) <= 2
}

export function screenModChoices (query: string, type: ModifierType, category: ItemCategory | undefined) {
  const fragment = key(query.replace(number, '')).replace(/[#%]/g, '')
  if (fragment.length < 4) return []
  const choices = new Set<string>()
  for (const { template, shape } of catalogue(type)) {
    if (!shape.replace(/[#%]/g, '').includes(fragment)) continue
    const match = tryParseTranslation({
      string: template.replace('#', '10'), unscalable: false
    }, type, category, true)
    if (match && (!match.stat.trade.option || match.roll)) choices.add(template)
    if (choices.size >= 10) break
  }
  return [...choices]
}
