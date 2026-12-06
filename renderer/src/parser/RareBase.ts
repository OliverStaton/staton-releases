import { ITEMS_ITERATOR, type BaseType } from '@/assets/data'
import { distance } from 'fastest-levenshtein'

const wordsOf = (name: string) => name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\d]+/gu) ?? []
let previousItems: typeof ITEMS_ITERATOR | undefined
const basesBySuffix = new Map<string, Array<{ item: BaseType, words: string[] }>>()

export function recoverRareBase (headings: ReadonlyArray<string | null | undefined>): BaseType | undefined {
  if (previousItems !== ITEMS_ITERATOR) {
    basesBySuffix.clear()
    for (const item of ITEMS_ITERATOR('"namespace":"ITEM"')) {
      if (!item.craftable) continue
      const words = wordsOf(item.name)
      if (words.length < 2) continue
      const suffix = words.at(-1)!
      const bases = basesBySuffix.get(suffix) ?? []
      bases.push({ item, words })
      basesBySuffix.set(suffix, bases)
    }
    previousItems = ITEMS_ITERATOR
  }

  const matches = new Map<string, BaseType>()
  for (const heading of headings) {
    if (!heading) continue
    const words = wordsOf(heading)
    if (words.length < 2) continue
    for (const base of basesBySuffix.get(words.at(-1)!) ?? []) {
      if (base.words.length !== words.length) continue
      const differing = words.flatMap((word, index) => word === base.words[index] ? [] : [index])
      if (differing.length !== 1) continue
      const index = differing[0]
      const left = words[index]
      const right = base.words[index]
      const length = Math.min(left.length, right.length)
      if (length >= 6 && distance(left, right) <= (length >= 8 ? 2 : 1)) matches.set(base.item.refName, base.item)
      if (matches.size > 1) return
    }
  }
  return matches.values().next().value
}
