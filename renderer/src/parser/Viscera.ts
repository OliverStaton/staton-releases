import visceraNames from '@/assets/data/viscera-names.json'
import { distance } from 'fastest-levenshtein'

const titleKey = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s'’]/g, '')
const titles = new Map((visceraNames as string[]).flatMap(base =>
  ['', 'Lesser ', 'Greater '].map(prefix => {
    const name = prefix + base
    return [titleKey(name), { name, base }] as const
  })))

export function findViscera (title: string) {
  return titles.get(titleKey(title))
}

export function recoverVisceraHeading (title: string, slot: string) {
  const tier = /^(greater|lesser)\s+/i.exec(title.trim())
  if (!tier) return
  const stemReading = title.trim().slice(tier[0].length).normalize('NFKD').toLowerCase().replace(/[^a-z]/g, '')
  const suffix = ' ' + slot.toLowerCase()
  const candidates = (visceraNames as string[]).filter(base => {
    if (!base.toLowerCase().endsWith(suffix)) return false
    const stem = base.slice(0, -suffix.length).toLowerCase().replace(/[^a-z]/g, '')
    if (stem.length < 7 || stemReading.length > stem.length + slot.length + 2) return false
    // The slot row can corroborate a damaged suffix. Require a distinctive base stem.
    return stemReading.startsWith(stem.slice(0, -2)) && distance(stemReading.slice(0, stem.length), stem) <= 1
  })
  if (candidates.length === 1) return findViscera(tier[1] + ' ' + candidates[0])
}
