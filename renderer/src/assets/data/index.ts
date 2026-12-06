import fnv1a from '@sindresorhus/fnv1a'
import type { BaseType, DropEntry, Stat, StatOrGroup, StatMatcher, TranslationDict } from './interfaces'

export * from './interfaces'

export let ITEM_DROP: DropEntry[]
export let CLIENT_STRINGS: TranslationDict
export let CLIENT_STRINGS_REF: TranslationDict

export let ITEM_BY_TRANSLATED: (ns: BaseType['namespace'], name: string) => BaseType[] | undefined = () => undefined
export let ITEM_BY_REF: (ns: BaseType['namespace'], name: string) => BaseType[] | undefined = () => undefined
export let ITEMS_ITERATOR: (includes: string, andIncludes?: string[]) => Generator<BaseType> = function * () {}

export let ALTQ_GEM_NAMES: () => Generator<string> = function * () {}
export let REPLICA_UNIQUE_NAMES: () => Generator<string> = function * () {}

export let STAT_BY_MATCH_STR: (name: string) => { matcher: StatMatcher, stat: Stat } | undefined = () => undefined
export let STAT_BY_MATCH_STR_V2: (name: string) => StatOrGroup | undefined = () => undefined
export let SCREEN_STAT_MATCHER: (name: string, repairGlyphs?: boolean) => string | undefined = () => undefined
export let SCREEN_TRADE_STAT: (name: string, type: string) => Stat | undefined = () => undefined
export let SCREEN_TRADE_STATS: () => Iterable<Stat> = () => []
export type ScreenRollRange = readonly [number, number]
export type ScreenItemModEntries = Array<[string, Array<[string, ScreenRollRange | null]>]>
export interface ScreenModContextData {
  explicit: ScreenItemModEntries
  implicit: ScreenItemModEntries
  references: string[]
  affixes: Array<[string, number[]]>
  profiles: Array<[string, string]>
}
export let SCREEN_MOD_CONTEXT: ScreenModContextData | undefined
export let STAT_BY_REF_V2: (name: string) => StatOrGroup | undefined = () => undefined
export let STATS_ITERATOR: (includes: string, andIncludes?: string[]) => Generator<Stat> = function * () {}

function dataBinarySearch (data: Uint32Array, value: number, rowOffset: number, rowSize: number) {
  let left = 0
  let right = (data.length / rowSize) - 1
  while (left <= right) {
    const mid = Math.floor((left + right) / 2)
    const midValue = data[(mid * rowSize) + rowOffset]
    if (midValue < value) {
      left = mid + 1
    } else if (midValue > value) {
      right = mid - 1
    } else {
      return mid
    }
  }
  return -1
}

function ndjsonFindLines<T> (ndjson: string) {
  // it's preferable that passed `searchString` has good entropy
  return function * (searchString: string, andIncludes: string[] = []): Generator<T> {
    let start = 0
    while (start !== ndjson.length) {
      const matchPos = ndjson.indexOf(searchString, start)
      if (matchPos === -1) break
      // works for first line too (-1 + 1 = 0)
      start = ndjson.lastIndexOf('\n', matchPos) + 1
      const end = ndjson.indexOf('\n', matchPos)
      const jsonLine = ndjson.slice(start, end)
      if (andIncludes.every(str => jsonLine.includes(str))) {
        yield JSON.parse(jsonLine) as T
      }
      start = end + 1
    }
  }
}

function itemNamesFromLines (items: Generator<BaseType>) {
  let cached = ''
  return function * (): Generator<string> {
    if (!cached.length) {
      for (const item of items) {
        cached += (item.name + '\n')
      }
    }

    let start = 0
    while (start !== cached.length) {
      const end = cached.indexOf('\n', start)
      yield cached.slice(start, end)
      start = end + 1
    }
  }
}

async function loadItems (language: string) {
  const ndjson = await (await fetch(`${import.meta.env.BASE_URL}data/${language}/items.ndjson`)).text()
  const INDEX_WIDTH = 2
  const indexNames = new Uint32Array(await (await fetch(`${import.meta.env.BASE_URL}data/${language}/items-name.index.bin`)).arrayBuffer())
  const indexRefNames = new Uint32Array(await (await fetch(`${import.meta.env.BASE_URL}data/${language}/items-ref.index.bin`)).arrayBuffer())

  function commonFind (index: Uint32Array, prop: 'name' | 'refName') {
    return function (ns: BaseType['namespace'], name: string): BaseType[] | undefined {
      let start = dataBinarySearch(index, Number(fnv1a(`${ns}::${name}`, { size: 32 })), 0, INDEX_WIDTH)
      if (start === -1) return undefined
      start = index[start * INDEX_WIDTH + 1]
      const out: BaseType[] = []
      while (start !== ndjson.length) {
        const end = ndjson.indexOf('\n', start)
        const record = JSON.parse(ndjson.slice(start, end)) as BaseType
        if (record.namespace === ns && record[prop] === name) {
          out.push(record)
          if (!record.disc && !record.unique) break
        } else { break }
        start = end + 1
      }
      return out
    }
  }

  ITEM_BY_TRANSLATED = commonFind(indexNames, 'name')
  ITEM_BY_REF = commonFind(indexRefNames, 'refName')
  ITEMS_ITERATOR = ndjsonFindLines<BaseType>(ndjson)
  ALTQ_GEM_NAMES = itemNamesFromLines(ITEMS_ITERATOR('altQuality":["Anomalous'))
  REPLICA_UNIQUE_NAMES = itemNamesFromLines(ITEMS_ITERATOR('refName":"Replica'))
}

const screenKey = (text: string) => text.normalize('NFKC')
  .replaceAll('\u200B', '')
  .replace(/[’‘]/g, "'").replace(/[‐‑‒–−]/g, '-').replace(/\s+%/g, '%').replace(/\s+/g, ' ').trim().toLowerCase()
const compactKey = (text: string) => text.replaceAll(' ', '')
const glyphKey = (text: string) => compactKey(text).normalize('NFD').replace(/\p{M}/gu, '').replaceAll("'", '')
  .replaceAll('rn', 'm').replaceAll('vv', 'w').replaceAll('cl', 'd').replace(/[il|]/g, 'i')

async function loadStats (language: string) {
  const ndjson = await (await fetch(`${import.meta.env.BASE_URL}data/${language}/stats.ndjson`)).text()
  const INDEX_WIDTH = 2
  const indexRef = new Uint32Array(await (await fetch(`${import.meta.env.BASE_URL}data/${language}/stats-ref.index.bin`)).arrayBuffer())
  const indexMatcher = new Uint32Array(await (await fetch(`${import.meta.env.BASE_URL}data/${language}/stats-matcher.index.bin`)).arrayBuffer())
  type ScreenMatcherIndex = Map<string, string | null>
  let screenMatchers: {
    spaced: ScreenMatcherIndex
    compact: ScreenMatcherIndex
    glyphs: ScreenMatcherIndex
  } | undefined
  const addScreenMatcher = (index: ScreenMatcherIndex, key: string, text: string) => {
    const previous = index.get(key)
    index.set(key, previous === undefined || previous === text ? text : null)
  }
  SCREEN_STAT_MATCHER = (name, repairGlyphs = false) => {
    if (!screenMatchers) {
      screenMatchers = { spaced: new Map(), compact: new Map(), glyphs: new Map() }
      for (const line of ndjson.split('\n')) {
        if (!line.trim()) continue
        const row: StatOrGroup = JSON.parse(line)
        for (const stat of ('stats' in row ? row.stats : [row])) {
          for (const matcher of stat.matchers) {
            for (const text of [matcher.string, matcher.advanced]) {
              if (!text) continue
              const key = screenKey(text)
              addScreenMatcher(screenMatchers.spaced, key, text)
              addScreenMatcher(screenMatchers.compact, compactKey(key), text)
              addScreenMatcher(screenMatchers.glyphs, glyphKey(key), text)
            }
          }
        }
      }
    }
    const key = screenKey(name)
    const exact = screenMatchers.spaced.get(key) ?? screenMatchers.compact.get(compactKey(key))
    if (exact || !repairGlyphs) return exact ?? undefined
    // Keep identical keys for distinct descriptions ambiguous, including short lines.
    return key.length >= 14 ? screenMatchers.glyphs.get(glyphKey(key)) ?? undefined : undefined
  }

  STAT_BY_REF_V2 = function (ref: string) {
    let start = dataBinarySearch(indexRef, Number(fnv1a(ref, { size: 32 })), 0, INDEX_WIDTH)
    if (start === -1) return undefined
    start = indexRef[start * INDEX_WIDTH + 1]
    const end = ndjson.indexOf('\n', start)
    return JSON.parse(ndjson.slice(start, end))
  }

  STAT_BY_MATCH_STR_V2 = function (matchStr: string) {
    let start = dataBinarySearch(indexMatcher, Number(fnv1a(matchStr, { size: 32 })), 0, INDEX_WIDTH)
    if (start === -1) return undefined
    start = indexMatcher[start * INDEX_WIDTH + 1]
    const end = ndjson.indexOf('\n', start)
    const statOrGroup = JSON.parse(ndjson.slice(start, end)) as StatOrGroup
    const stats = ('stats' in statOrGroup) ? statOrGroup.stats : [statOrGroup]
    if (!stats.some(stat =>
      stat.matchers.some(m => m.string === matchStr || m.advanced === matchStr))
    ) {
      // console.log('fnv1a32 collision')
      return undefined
    }
    return statOrGroup
  }

  STAT_BY_MATCH_STR = function (matchStr: string) {
    const statOrGroup = STAT_BY_MATCH_STR_V2(matchStr)
    if (!statOrGroup) return undefined

    let stat: Stat
    if ('stats' in statOrGroup) {
      const stats = statOrGroup.stats.filter(stat =>
        stat.matchers.some(m => m.string === matchStr || m.advanced === matchStr))
      if (stats.length !== 1) return undefined
      stat = stats[0]
    } else {
      stat = statOrGroup
    }
    const matcher = stat.matchers.find(m =>
      m.string === matchStr || m.advanced === matchStr)!
    return { stat, matcher }
  }

  const _STATS_ITERATOR = ndjsonFindLines<StatOrGroup>(ndjson)

  STATS_ITERATOR = function * (includes, andIncludes) {
    for (const statOrGroup of _STATS_ITERATOR(includes, andIncludes)) {
      if ('stats' in statOrGroup) {
        for (const stat of statOrGroup.stats) {
          yield stat
        }
      } else {
        yield statOrGroup
      }
    }
  }
}

async function loadScreenTradeStats (lang: string) {
  SCREEN_TRADE_STAT = () => undefined
  SCREEN_TRADE_STATS = () => []
  if (lang !== 'en') return

  const response = await fetch(`${import.meta.env.BASE_URL}data/en/screen-trade-stats.json`)
  if (!response.ok) return
  const entries: Array<[string, string]> = await response.json()
  const stats = new Map<string, Stat>()
  for (const [id, text] of entries) {
    const type = id.split('.')[0]
    const key = type + ':' + screenKey(text).replace(/\+#/g, '#')
    stats.set(key, {
      ref: text,
      matchers: [{ string: text }],
      better: 0,
      screenTradeFallback: true,
      trade: { ids: { [type]: [id] } }
    })
  }
  SCREEN_TRADE_STAT = (text, type) => stats.get(type + ':' + screenKey(text).replace(/\+#/g, '#'))
  SCREEN_TRADE_STATS = () => stats.values()
}

export function pseudoStatByRef (ref: string): Stat | undefined {
  const statOrGroup = STAT_BY_REF_V2(ref)
  if (statOrGroup != null && 'stats' in statOrGroup) {
    return statOrGroup.stats.find(stat =>
      stat.ref === ref &&
      'pseudo' in stat.trade.ids)
  }
  return statOrGroup
}

// assertion, to avoid regressions in stats.ndjson
const DELAYED_STAT_VALIDATION = new Set<string>()
// type StatCheck =
//   | 'ref-match' // text will be used for comparison with other stat refs
//   | 'pseudo-find' // text will only be used in `pseudoStatByRef`
export function stat (text: string) {
  DELAYED_STAT_VALIDATION.add(text)
  return text
}

export async function init (lang: string) {
  CLIENT_STRINGS_REF = (await import(/* @vite-ignore */`${import.meta.env.BASE_URL}data/en/client_strings.js`)).default
  ITEM_DROP = await (await fetch(`${import.meta.env.BASE_URL}data/item-drop.json`)).json()

  await Promise.all([
    loadForLang(lang),
    fetch(`${import.meta.env.BASE_URL}data/en/screen-mod-context.json`).then(async response => {
      if (response.ok) SCREEN_MOD_CONTEXT = await response.json()
    }).catch(() => { SCREEN_MOD_CONTEXT = undefined })
  ])

  for (const text of DELAYED_STAT_VALIDATION) {
    const statOrGroup = STAT_BY_REF_V2(text)
    if (!statOrGroup) {
      throw new Error(`Cannot find stat: ${text}`)
    }
    if (
      'stats' in statOrGroup &&
      // other languages are allowed to have unrelated stats grouped with our `ref`
      lang === 'en' &&
      statOrGroup.stats.some(stat => stat.ref !== text)
    ) {
      // TODO implement `StatCheck` if this causes error later.
      // This check cannot be delegated to ndjson creation time because only
      // a subset of groups need to adhere to it (that are seen in `stat()`).
      throw new Error(`Some stats have different ref text: ${text}`)
    }
  }
  DELAYED_STAT_VALIDATION.clear()
}

export async function loadForLang (lang: string) {
  CLIENT_STRINGS = (await import(/* @vite-ignore */`${import.meta.env.BASE_URL}data/${lang}/client_strings.js`)).default
  await loadItems(lang)
  await loadStats(lang)
  await loadScreenTradeStats(lang)
}
