import { ITEM_BY_REF, ITEMS_ITERATOR, type BaseType } from '@/assets/data'
import { distance } from 'fastest-levenshtein'
import type { ScreenItem } from '@ipc/types'
import { ItemCategory } from './meta'
import { ENCHANT_LINE, parseModInfoLine, SCREEN_CRAFTED_HEADER, SCREEN_ENCHANT_HEADER, SCREEN_FRACTURED_HEADER, SCREEN_SYNTHESISED_HEADER } from './advanced-mod-desc'
import { ModifierType } from './modifiers'
import { recoverRareBase } from './RareBase'
import { looksLikeSameScreenMod, outsideScreenModRange, recoverScreenMod, screenModifierContext } from './ScreenModifierRecovery'
import type { RecoveredScreenMod, ScreenModifierContext } from './ScreenModifierRecovery'
import { inferScreenModifier, SCREEN_STAT_LINE_LIMIT, SCREEN_UNCERTAIN_ROLL, tryParseTranslation } from './stat-translations'
import { findViscera, recoverVisceraHeading } from './Viscera'

const ItemProperties = [
  'Quality', 'Armour', 'Evasion Rating', 'Energy Shield', 'Ward', 'Memory Strands',
  'Chance to Block', 'Physical Damage', 'Elemental Damage',
  'Critical Strike Chance', 'Attacks per Second', 'Level', 'Map Tier', 'Item Rarity', 'Monster Pack Size'
]
const SectionProperties = ['Item Level', 'Sockets']
const DisplayProperties = [
  'Weapon Range', 'Melee Strike Range', 'Uses per Second', 'Mana Cost', 'Reservation',
  'Cast Time', 'Cooldown Time', 'Experience', 'Requirements', 'Limited to', 'Item Class', 'Monster Level', 'Atlas Drops'
]
const ItemFlags = ['Unidentified', 'Corrupted', 'Mirrored', 'Split']
const HeaderTypes = [
  'Master Crafted Prefix Modifier', 'Master Crafted Suffix Modifier',
  'Fractured Prefix Modifier', 'Fractured Suffix Modifier', 'Corruption Implicit Modifier',
  'Foulborn Unique Modifier', 'Vestigial Implicit Modifier', 'Implicit Modifier', 'Unique Modifier', 'Prefix Modifier', 'Suffix Modifier'
]
const normalize = (text: string) => text.trim().replaceAll('’', "'").replace(/\s+/g, ' ').toLowerCase()
const labelKey = (text: string) => normalize(text).replace(/[\s-]/g, '')
const fieldLabels = new Map([...ItemProperties, ...SectionProperties, ...DisplayProperties]
  .map(label => [labelKey(label), label]))
const categoryLabels = new Set(Object.values(ItemCategory).flatMap(category => {
  const key = labelKey(category)
  const shorter = key.replace('handed', 'hand')
  return [key, key + 's', shorter, shorter + 's']
}))
const stackSize = /\bstack\s*size\s*[:.]\s*(\d[\d, ]*)\s*\/\s*(\d+)/i
const neutralItemFooter = /^amount\s+in\s+(?:stash\s+tab|inventory)\s*[:.]\s*[\d, .]*$|\bfixed upon the lightless hollow\b/i
const listingPriceFooter = /^asking\s+price\s*:/i
const detachedListingPrice = /^\d{1,3}(?:,\d{3})+$/
const gemLevelLabel = /^(?:[a-z0-9]\s+)?level\s*[:./;,„]\s*/i
const tooltipLabels = /^(requires|requirements|right.click|shift.click|item class)\b/i
const detachedDefence = /^\d+\s*\(\d+\s*[-.]\s*\d+\)$/
const requirementValues = /^\d{1,3}(?:\s+(?:str|dex|int))?(?:(?:\s*,\s*|\s+)\d{1,3}(?:\s+(?:str|dex|int))?){1,2}\s*,?$/i
const flaskProperties = /^(?:lasts\s+\d|c\s*[o0]?\s*nsumes\s+\d|currently has\s+\d|recovers?\s+\d.*\bover\s+\d)/i
const flaskReminder = /^[-—\s]*lasts for \d+(?:[.,]\d+)? seconds?\s*\)$/i
const mapFooter = /^(?:travel\s*-?\s*to\s*a\s+map\b|(?:using this in a personal\s+)?map device\b|(?:maps\s+)?can only be used once\b)/i
const stunThresholdHelp = /^\W*the\s+stun\s+threshold.{0,30}\bhow\s+much\b(?:.*\)\s*$|\s+damage\s+can\s+stun\b)/i
const stunThresholdStat = /^stun threshold is based on energy shield instead of life\b/i
const spellSuppressionHelp = /\bof damage from suppressed hits and\b/i
const freezeHelp = /^(?:\(freeze lowers enemy action speed\b|based on the cold damage of the hit\))/i
const jewelSocketHelp = /^(?:(?:place|puce)\s+.{0,38}\bsocket\s+on\s+the\s+passive\s+skill\b|(?:tree\.\s*right\s+\S+\s+to\s+)?r[eé]move\s+from\s+the\s+socket\b)/i
const abyssSocketHelp = /^(?:p[li]ace|puce)\s+into an abyssal socket on an item\b/i
const clusterSocketHelp = /(?:passives do not interact\b|^radiuses\b.*\bremove from the socket|^remove from the socket\.?$)/i
const clusterSocketPlacement = /\b(?:[li]arge|medium|small)\s+jewel\s+[s5][op]cket(?:\b|[op]n\b)|^(?:place|puce)\s+into an allocated\s+(?:small|medium|large)(?:[, ]+(?:or\s+)?(?:small|medium|large)){0,2}\s+jewel\b/i
const screenUnscalable = ' — Unscalable Value'
const flaskHelpPrefixes = ['rightclicktodrink', 'canonlyholdcharges', 'whileinbelt', 'inbeltrefills', 'refillsasyoukillmonsters']
const elementalFlasks = [['Ruby Flask', 'fire'], ['Sapphire Flask', 'cold'], ['Topaz Flask', 'lightning']]
const gainChargesOnHit = /^gain \d+ charges? when you are hit by an enemy$/i

function isRequirementLine (line: string): boolean {
  const label = normalize(line.replace(/^[a-z]\s+(?=requires\b)/i, ''))
    .normalize('NFKD').replace(/[\p{M}'"_]/gu, '').replace(/€/g, 'e')
  const verb = /^(re[a-z0-9]{5,7})\s*level(?:\s|:|$)/.exec(label)?.[1]
  return labelKey(label).startsWith('requireslevel') || Boolean(verb &&
    (distance(verb, 'requires') <= 1 || /^re[q0o][uv][i1l]r[e3][s5]$/.test(verb)))
}

function isFlaskHelp (line: string): boolean {
  const words = normalize(line).replace(/(?<=[a-z])[01](?=[a-z])/g, char => char === '0' ? 'o' : 'i')
  const compact = words.replace(/[^a-z0-9]/g, '')
  if (flaskHelpPrefixes.some(prefix => compact.startsWith(prefix))) return true
  if (compact.startsWith('right') && compact.includes('canonlyholdcharges')) return true
  if (/\d/.test(compact)) return false
  if (/^whuf\s+in\s+belt\b/.test(words)) return true

  // The footer is small italic text. Compare its known phrases only at the
  // beginning of the row, allowing the OCR to omit or substitute two letters.
  return flaskHelpPrefixes.some(prefix => {
    const last = Math.min(compact.length, prefix.length + 2)
    for (let length = prefix.length - 2; length <= last; length++) {
      if (distance(prefix, compact.slice(0, length)) <= 2) return true
    }
    return false
  })
}

function findField (line: string) {
  // Compressed tooltip text can add a glyph before the label or damage its punctuation.
  const explicitLabel = /^(?:[A-Z0-9]{1,2}[)\]'";,]\s*|[-•·]\s*)?([\p{L}][\p{L}\d\s'"€-]*?)\s*[:;.!?•±/]\s*(.*)$/iu.exec(line)
  const match = explicitLabel ?? /^([\p{L}][\p{L}\s'-]*?)\s+(?=[+\d])(.+)$/u.exec(line)
  if (!match) return
  const key = labelKey(match[1].normalize('NFKD').replace(/[\p{M}'"]/gu, '').replace(/€/g, 'e'))
  let name = fieldLabels.get(key)
  if (!name && explicitLabel && key.length >= 8 && /\d/.test(match[2])) {
    const neighbours = [...fieldLabels.keys()].map(label => ({ label, edits: distance(key, label) }))
      .filter(candidate => candidate.edits <= (key.length >= 13 ? 2 : 1) ||
        (candidate.label === 'elementaldamage' && candidate.edits === 3 && key.startsWith('eleme') &&
          /^\d+\s*-\s*\d+\b/.test(match[2])) ||
        (candidate.label === 'attackspersecond' && candidate.edits === 3 && key.endsWith('persecond') &&
          /^\d+[.,]\d+$/.test(match[2])))
      .sort((left, right) => left.edits - right.edits)
    if (neighbours[0] && neighbours[0].edits !== neighbours[1]?.edits) {
      name = fieldLabels.get(neighbours[0].label)
    }
  }
  if (name) return { name, rawValue: match[2] }
}

function fieldValue (name: string, raw: string): string | undefined {
  if (DisplayProperties.includes(name)) return
  if (name === 'Sockets') {
    const sockets = raw.toUpperCase().replace(/\s*-\s*/g, '-').replace(/\s+/g, ' ')
    if (/^(?:6 LINKED(?: SOCKETS)?|6[- ]LINK)$/.test(sockets)) return '6 Linked'
    return /^[RGBWAD](?:[ -][RGBWAD]){0,5}$/.test(sockets) ? sockets : undefined
  }
  // OCR confuses 0/O and 1/I/l. Only correct them inside a numeric property.
  let value = raw.replace(/^([+-]?)\s+(?=[\dOIl|])/, '$1')
    .replace(/^([+\dOIl|.,% -]+)/, digits =>
      digits.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1'))
  if (name === 'Attacks per Second' || name === 'Critical Strike Chance') {
    value = value.replace(/^(\d+),(\d+)/, '$1.$2')
  }
  if (name === 'Attacks per Second' && (!/^\d+(?:\.\d+)?$/.test(value) || Number(value) <= 0 || Number(value) > 20)) return
  if (name === 'Quality' && (!/^\+?\d{1,2}%?$/.test(value))) return
  if (name === 'Physical Damage') {
    const range = /^(\d+)\s*-\s*(\d+)/.exec(value)
    if (!range || Number(range[1]) > Number(range[2])) return
  }
  return /^[+]?\d/.test(value) ? value : undefined
}

const mapPropertyLabels = [
  ['itemrarity', 'Item Rarity'], ['rarity', 'Item Rarity'],
  ['monsterpacksize', 'Monster Pack Size'], ['itemlevel', 'Item Level']
] as const

function cleanMapProperty (line: string): string {
  const match = /^([\p{L}\s]+?)(?:\s*[:;.!|]\s*(.*)|\s+(?=[+\d])(.+))$/u.exec(line)
  if (!match) return line
  const label = labelKey(match[1])
  const closest = mapPropertyLabels.map(([key, name]) => ({ name, edits: distance(label, key) }))
    .filter(({ edits }) => edits <= (label.length >= 8 ? 2 : 1))
    .sort((left, right) => left.edits - right.edits)
  const best = closest[0]
  if (!best || closest.some(other => other.edits === best.edits && other.name !== best.name)) return line
  const value = (match[2] ?? match[3]).trim()
  const valid = best.name === 'Item Level' ? /^\d{1,3}$/ : /^\+?\s*\d{1,3}%$/
  return !value || valid.test(value) ? best.name + ': ' + value : line
}

const restrictionDamageTypes = ['Chaos', 'Cold', 'Fire', 'Lightning', 'Physical']

function damageTypeRestriction (text: string) {
  const match = /^[ci]annot roll modifiers of non[- ]([a-z]+) damage types(?:\s*—\s*unscalable valu[e{]?)?$/i.exec(text)
  if (!match) return
  const candidates = restrictionDamageTypes.filter(type => distance(type.toLowerCase(), match[1].toLowerCase()) <= 1)
  if (candidates.length === 1) return `Cannot roll Modifiers of Non-${candidates[0]} Damage Types`
}

function cleanGuardianWeaponTrigger (line: string) {
  const trigger = /^((?:\d+%\s+chance to\s+)?trigger\s+leve[li]\.?\s+\d+)\s+([\p{L}.\s{}()']{6,24}?)\s+guardian'?s weapon\s+(when animated (?:guardian|weapon)\b.*)$/iu.exec(line)
  if (!trigger) return
  const skill = trigger[2].toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '')
  if (distance(skill.slice(-7), 'animate') > 2) return
  const prefix = trigger[1].replace(/\bleve[il]\.?\s+/i, 'Level ')
  const condition = trigger[3].replace(/\bki[l1.]+s(?=\s+an enemy\b)/i, 'kills')
  return `${prefix} Animate Guardian's Weapon ${condition}`
}

function cleanRampageSoul (line: string): string | undefined {
  const text = line.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase()
  const suffix = /^kills grant an additional vaal soul if you have (rampa[\p{L}\s]+)$/u.exec(text)?.[1]
  if (suffix && distance(labelKey(suffix), 'rampagedrecently') <= 4) {
    return 'Kills grant an additional Vaal Soul if you have Rampaged Recently'
  }
}

function cleanClusterGrant (line: string): string {
  line = line
    .replace(/^(1 added\s*passive\s+ski(?:ll|i\.i\.)\s*is\s*)(?:\+i|ii)eraldry$/i, '1 Added Passive Skill is Heraldry')
    .replace(/^dded smaia\. passive skii\.i\.s grant:\s*(\d+% increased damage while affected by a )i iera[i.]\.d$/i,
      'Added Small Passive Skills grant: $1Herald')
  const sockets = /^(\d+) added passive ([\p{L}. -]{4,12}?)\s+(are|is a)\s+([\p{L}.]{4,7})\s+sockets?$/iu.exec(line)
  if (sockets) {
    const [, count, skill, verb, jewel] = sockets
    const compact = (text: string) => text.toLowerCase().replace(/[^a-z]/g, '')
    const expectedSkill = verb.toLowerCase() === 'are' ? 'skills' : 'skill'
    if (distance(compact(skill), expectedSkill) <= 2 && distance(compact(jewel), 'jewel') <= 1) {
      return expectedSkill === 'skill' ? `${count} Added Passive Skill is a Jewel Socket`
        : `${count} Added Passive Skills are Jewel Sockets`
    }
  }
  const colon = line.indexOf(':')
  if (colon < 20 || colon > 42) return line
  const heading = line.slice(0, colon).normalize('NFKD').replace(/[^a-z]/gi, '').toLowerCase()
  // The additional small-passive modifier is explicit and has its own Trade ID.
  if (heading === 'addedsmallpassiveskillsalsogrant') return line
  const canonical = 'Added Small Passive Skills grant'
  const damagedHeading = heading.endsWith('grant') && distance(heading, labelKey(canonical)) <= 4
  if ((heading.startsWith('added') && damagedHeading) || /^(?:p?ed)smallpassiveskillsgrant$/.test(heading)) {
    const effect = line.slice(colon + 1).trim()
      .replace(/^(\d+%\s+)inckeased\b/i, '$1increased')
      .replace(/^(\d+% increased Spell) dam(?:ag?)?$/i, '$1 Damage')
    return `${canonical}: ${effect}`
  }
  return line
}

function cleanResistance (line: string): string {
  const match = /^([+-]\d+(?:\(\d+-\d+\))?% to )([\p{L}\d.,@|]+) resistance[.,]?$/iu.exec(line)
  if (!match) return line
  const element = match[2]
  if (/^co(?:l|i\.?|1|\|)d$/i.test(element)) return `${match[1]}Cold Resistance`
  if (/^[li]i[gch]htnin[cg]$/i.test(element.replace(/[^a-z]/gi, ''))) return `${match[1]}Lightning Resistance`
  return line
}

function damagedRequirementLine (line: string, foreground?: string): boolean {
  if (foreground) {
    const text = normalize(line).normalize('NFKD').replace(/\p{M}/gu, '')
    const reading = /^([a-z\d {]{7,19}?)\s*[li]evel\s*:?\s*(\d{1,3})(?:\s|,|$)/.exec(text)
    if (!reading || reading[2] !== /^\s*(\d{1,3})(?=\s|,|$)/.exec(foreground)?.[1]) return false
    const label = reading[1].replace(/[^a-z]/g, '')
    const verb = /^\d/.test(text) ? label.slice(-8) : label
    return /res$/.test(verb) && distance(verb, 'requires') <= 3
  }
  const label = /^(r[a-z]{6,8})\s+([a-z]{4,6})\s*:?\s*\d{1,3}(?:\s|,|$)/i.exec(line)
  return Boolean(label && distance(label[1].toLowerCase(), 'requires') <= 4 &&
    distance(label[2].toLowerCase(), 'level') <= 2)
}

function cleanLine (raw: string): string {
  const line = raw.normalize('NFKC').trim().replace(/[−‐‑–]/g, '-').replaceAll('’', "'")
    .replace(/^(?:6|six)[ -]linked sockets$/i, 'Sockets: 6 Linked')
    .replace(/^,\s*(?=(?:adds|grants|gains?|recovers?|deals?)\b)/i, '')
    .replace(/^[A-Z]\s+(?=(?:(?:increases|adds|grants|deals?|gain)\b|[+-]\s*\d))/i, '')
    .replace(/^[/\\|]\s*(?=[+-]\s*\d)/, '')
    .replace(/(?<![\p{L}\d])([+-]?\s*\d+(?:\.\d+)?)\s*(?:\?6|%[06]|°?\/[o0])(?=\s*\p{L})/giu, '$1%')
    .replace(/(?<![\p{L}\d])([+-]?\s*[Il|Oo\d]+(?:[.,][Il|Oo\d]{1,2})?)(?=\s*%)/gu, (value) =>
      /\d/.test(value) ? value.trim().replace(/[Il|]/g, '1').replace(/[Oo]/g, '0').replace(',', '.') : value)
    .replace(/(?<=\p{L})['"`´]$/u, '')
    .replace(/^(\d+%\s+chance\s+to\s+\p{L}+)\s*-$/iu, '$1')
    .replace(/^([+-])\s+(?=\d)/, '$1')
    .replace(/([\d%])\s+\((?=[\d-])/, '$1(')
    .replace(/^physica[liv]\s+damagev(?=\s*\d+\s*-\s*\d+$)/i, 'Physical Damage: ')
    .replace(/^physical\s+damages(?=\s+\d+\s*-\s*\d+$)/i, 'Physical Damage:')
    .replace(/^physical daoage(?=\s*:)/i, 'Physical Damage')
    .replace(/^(?:p[!l]\s*iysical damage|pl\s*iysical damacl|physical domage|phlyslcalhdamace)(?:\s*[:•.]\s*)+/i, 'Physical Damage: ')
    .replace(/^cri i ical sirikl cl iancl\s*:/i, 'Critical Strike Chance:')
    .replace(/^critical strike chanqy\s*[:•.]+\s*/i, 'Critical Strike Chance: ')
    .replace(/^attacks (?:pen second|per secoåd)\s*:/i, 'Attacks per Second:')
    .replace(/^one handed sw0rm$/i, 'One Handed Sword')
    .replace(/^weapon ranges\s+(\d)\s+(\d)\s+metres$/i, 'Weapon Range: $1.$2 metres')
    .replace(/^rancl:\s*(?=\d+\.\d+$)/i, 'Weapon Range: ')
    .replace(/^grants level (\d+) \(denw$/i, 'Grants Level $1 Envy')
    .replace(/^increases and reductions to (lightning|fire)\s*damage ['’]?a(?:l|1-)so apply to effect of$/i,
      'Increases and Reductions to $1 Damage also apply to Effect of')
    .replace(/^auras from lichtninc skills at (\d+)% of their value, up to a maximum of 150%$/i,
      'Auras from Lightning Skills at $1% of their value, up to a maximum of 150%')
    .replace(/^auras from lightning skills at (\d+)% pf their vahuse! up to a maximum of 150%$/i,
      'Auras from Lightning Skills at $1% of their value, up to a maximum of 150%')
    .replace(/^critica[lül]['\s]*strik[eé]\s+chance(?=\s*:)/i, 'Critical Strike Chance')
    .replace(/^gai[nv]\s*(?=\d+\s+life\s+per\s+enemy\s+killed$)/i, 'Gain ')
    .replace(/^(regenerate \d+(?:[.,]\d+)? life per second)\s+[a-z]$/i, '$1')
    .replace(/^armou\p{L}(?=\s*[:.]\s*\d)/iu, 'Armour')
    .replace(/^armou[rq](?:r|i)(?=\s*\d{1,5}(?:\(\d+-\d+\))?$)/i, 'Armour: ')
    .replace(/^(?:armours|aruour:|,armour:)(?=\s*\d{1,5}(?:\(\d+-\d+\))?$)/i, 'Armour: ')
    .replace(/^energy\s+(?:shieldf|shfl elb:|shf[li]elb:|sl-fl elb:|sl-flelb:|s141elb:)\s*(\d{1,5})?$/i, 'Energy Shield: $1')
    .replace(/^en'?ergy shield[?7]\s*(\d{1,5})$/i, 'Energy Shield: $1')
    .replace(/^energy shieldz\s*(\d{1,5})$/i, 'Energy Shield: $1')
    .replace(/^energy\*shield(?=:\s*\d)/i, 'Energy Shield')
    .replace(/^energy shields(\d{1,4})$/i, 'Energy Shield: 5$1')
    .replace(/^(gain \d+)fnercy shield when you block$/i, '$1 Energy Shield when you Block')
    .replace(/^tarmour(?=\s*:\s*\d)/i, 'Armour')
    .replace(/^li[mv]ited\s+to(?=\s*[:.])/i, 'Limited to')
    .replace(/^([+]\d+(?:\(\d+-\d+\))?\s+to\s+all)[.,]+\s*(?=attributes\s*$)/i, '$1 ')
    .replace(/^(\+\d+(?:\(\d+-\d+\))? to )(?:at\.l\. attributes|awaitributes)$/i, '$1all Attributes')
    .replace(/^(\+\d+(?:\(\d+-\d+\))? to level of )(?:ayv\s*minion skill|al\.l\. minion s[kc]it\.1\.) gems$/i,
      '$1all Minion Skill Gems')
    .replace(/^(\d+(?:\(\d+-\d+\))?% increased damage per 15 )intei\.i\.i[gc]ence$/i, '$1Intelligence')
    .replace(/^(\+\d+(?:\(\d+-\d+\))?%) tb all elemental resistances$/i, '$1 to all Elemental Resistances')
    .replace(/^(\+?\d{3,})% (chance to block (?:spell|attack) damage)$/i,
      (line, value: string, label: string) => Number(value) > 100 ? label : line)
    .replace(/^(trigger level)\s*(\d+)["']?\s+death\s+aur(?:a\s+|&\s*)when equipped$/i,
      '$1 $2 Death Aura when Equipped')
    .replace(/^(you take \d+)[.a]\s*(?=chaos damage per second for \d+ seconds on kill$)/i, '$1 ')
    .replace(/\b(physical|cold|fire|lightning|chaos)[.,]\s+(?=damage\b)/i, '$1 ')
    .replace(/^(\+\d+(?:\(\d+-\d+\))? to maximum energy )sh[ijtl1][ef][il1]\.?d[.,]?$/i, '$1Shield')
    .replace(/^min[1i][8o]ns(?= have \+\d+% to all elemental resistances$)/i, 'Minions')
    .replace(/^minions dea[i1]-?\s*(?=\d+% increased damage$)/i, 'Minions deal ')
    .replace(/^([+-]\d+) to lwe[il][.]? of socketed support gems$/i, '$1 to Level of Socketed Support Gems')
    .replace(/^(minions )dea(?:c|i\.) (?=\d+ to \d+ additional (?:physical|fire|cold|lightning|chaos) damage$)/i, '$1deal ')
    .replace(/^(\d+% of physical )damace(?= taken recouped as life$)/i, '$1damage')
    .replace(/^weapon\s*range(?=\s*[\dil]+\.\s*[\dil]+\s+metres?x?$)/i, 'Weapon Range: ')
    .replace(/^(\d+%)\s+chanc[ev]\s*to\b/i, '$1 chance to')
    .replace(/^(?:qual[\p{L}\s'"]{1,5}:|qu[aåä]lity\s*[i!l:.])\s*(\+\d{1,2}%)['"]?$/iu, 'Quality: $1')
    .replace(/^qualit€\s*:?\s*(\+\d{1,2}%)$/i, 'Quality: $1')
    .replace(/^(?:puality|qu\+lity):\s*(\+\d{1,2}%)['"]?$/i, 'Quality: $1')
    .replace(/^quali\s*i\s*y\s*(\+\d{1,2}%)$/i, 'Quality: $1')
    .replace(/^([+-]\d+) to l vel of socketed skill gems$/i, '$1 to Level of Socketed Skill Gems')
    .replace(/^([+-]\d+ to level of socketed skill )gemo$/i, '$1Gems')
    .replace(/^([+-]\d+) to leve[li][.]? of socketed ski(?:i\.i\.|ll) gems$/i, '$1 to Level of Socketed Skill Gems')
    .replace(/^item rar[!|]ty(?=\s*:)/i, 'Item Rarity')
    .replace(/^evasion\s+ratin[cg][\p{L}\p{P}](?=\s*\d{1,5}(?:\(\d+-\d+\))?$)/iu, 'Evasion Rating: ')
    .replace(/^item\s+level(?:h|i{1,2})(?=\s*(?:\d+\s*)?$)/i, 'Item Level:')
    .replace(/^currently has o charges$/i, 'Currently has 0 Charges')
    .replace(/(?:\s*—\s*|\s+)[up]nsca[\p{L}, ]{2,7}\s+v?alu[eil{]?$/iu, screenUnscalable)
    .replace(/\s*—\s*unscalable\s+(?:vali|l)$/i, screenUnscalable)
    .replace(/^([+-]?\d+(?:\([+-]?\d+-[+-]?\d+\))?%)\s+(?:t\s*&\s*|w\s+)(?=(?:fire|cold|lightning|chaos)\s+resistance$)/i, '$1 to ')
    .replace(/\s*[-.,]+(?= — Unscalable Value$)/i, '')
    .replace(/^(bleeding cannot be inflicted)[\s-]*(on you)(?=\s+— Unscalable Value$|$)/i, '$1 $2')
    .replace(/^(\d+(?:\(\d+-\d+\))?%)\s+i(?:n|ry)creased\s+ignite\s*duration on enemies$/i,
      '$1 increased Ignite Duration on Enemies')
    .replace(/^(?:map is )?(occupied by the [a-z]+)\s*\(\s*[.…]*\s*\)(?=\s+— Unscalable Value$)/i, 'Map is $1')
  if (/^(?:coraupted|twice corrupted|corrupted(?:\.| i))$/i.test(line.normalize('NFKD').replace(/\p{M}/gu, ''))) return 'Corrupted'
  if (/^has\s+elder\b/i.test(line) && /^haseldershaperand[a-z0-9]{2,6}conquerorinfluences$/.test(
    normalize(line).normalize('NFKD').replace(/[^a-z0-9]/g, ''))) {
    return 'Has Elder, Shaper and all Conqueror Influences'
  }
  // The label behind a transparent tooltip can be picked up as an OCR row.
  return /^(?:guild\s+stash|asking prices|you assigned a price to this item recently[.,]?|a price \d+|\d{1,3}(?:,\d{3})+ a)$/i.test(line) ? '' : damageTypeRestriction(line) ??
    cleanGuardianWeaponTrigger(line) ?? cleanRampageSoul(line) ?? cleanResistance(line)
}

function modifierIconReadings (line: string): string[] {
  // A gem icon is sometimes read as one letter or a short group of symbols.
  // Each rewritten reading must match a catalogue entry before it can be used.
  const prefix = /^((?:s?ocketed?|soc ed) g[eé]m[s?]\s*are supp[o(p]rted(?: by)?|grants) (?:[li]evel|l vel) (\d+)\s+(.+)$/i.exec(line)
  if (!prefix) return []
  const [, verb, level, rest] = prefix
  const start = (verb.toLowerCase() === 'grants' ? 'Grants' : 'Socketed Gems are Supported by') + ' Level ' + level + ' '
  const skill = rest.replace(/^[^\p{L}\d\s]+\s*/u, '')
    .replace(/^[\p{L}\d]{1,2}[^\p{L}\d\s]+\s*/u, '')
    .replace(/^0\s+(?=\p{L})/u, '')
    .replace(/^increasedarea\b/i, 'Increased Area')
    .replace(/^blastchain m['’]ne\b/i, 'Blastchain Mine')
    .replace(/^o(?=concentrated effect support$)/i, '')
    .replace(/^otrap andwiine damage support$/i, 'Trap and Mine Damage Support')
    .replace(/\s+[—-]$/u, '')
    .replace(/\b([\p{L}]+)\s+s(?=\s+\p{L})/iu, "$1's")
  return [...new Set([start + skill, start + skill.replace(/^\p{L}(?=\p{L})/u, '')])]
}

function matchesModifier (line: string, category: ItemCategory | undefined, type: ModifierType) {
  const unscalable = line.endsWith(screenUnscalable)
  return tryParseTranslation({ string: unscalable ? line.slice(0, -screenUnscalable.length) : line, unscalable }, type, category, true)
}

function enchantment (line: string, category: ItemCategory | undefined): string | undefined {
  if (/^allocates/i.test(line.replace(/\s/g, ''))) {
    const parsed = matchesModifier(line, category, ModifierType.Enchant)
    if (parsed?.stat.anointments) return parsed.translation.string
  }
  if (category === ItemCategory.Flask && /^(used|reused)\b/i.test(line) &&
      matchesModifier(line, category, ModifierType.Enchant)) return line
}

function recognizedLine (line: string, category: ItemCategory | undefined, modType: ModifierType, inferType: boolean): boolean {
  if (!line) return false
  if (categoryLabels.has(labelKey(line)) || tooltipLabels.test(line) || stackSize.test(line) ||
      isRequirementLine(line) ||
      (category === ItemCategory.Flask && isFlaskHelp(line)) ||
      ItemFlags.some(flag => normalize(flag) === normalize(line))) return true
  const field = findField(line)
  if (field) return DisplayProperties.includes(field.name) || fieldValue(field.name, field.rawValue) !== undefined
  return Boolean(enchantment(line, category) || matchesModifier(line, category, modType) ||
    (inferType && inferScreenModifier({ string: line, unscalable: false }, category)))
}

type ScreenReading = [primary: string, alternate: string, targeted: string]

function cleanReadings (row: ScreenReading): ScreenReading {
  const clearPercent = /^([+-]?\d+)%\s+(\p{L}.*)$/iu
  const ambiguousPercent = /^([+-]?\d+)(0\/[o0])\s+(\p{L}.*)$/iu
  const markedAttribute = /^[.·•]\s*(\d+)\s+to\s+(all attributes|strength|dexterity|intelligence)$/i
  const label = (text: string) => normalize(text).replace(/[il]/g, 'l').replace(/[^\p{L}]/gu, '')
  return row.map(line => {
    const attribute = markedAttribute.exec(line)
    if (attribute && row.some(other => /^\+(\d+)\s+to\s/i.exec(other)?.[1] === attribute[1])) {
      return `+${attribute[1]} to ${attribute[2]}`
    }
    const ambiguous = ambiguousPercent.exec(line)
    if (!ambiguous) return cleanLine(line)
    const [, prefix, , tail] = ambiguous
    const values = new Set(row.flatMap(other => {
      const clear = clearPercent.exec(other)
      return clear && label(clear[2]) === label(tail) ? [clear[1]] : []
    }))
    // In some fonts OCR spells '%' as '0/0'. Keep the existing repair
    // for '/0' unless the other pass confirms that the zero belongs to '%'.
    return values.size === 1 && values.has(prefix) ? cleanLine(prefix + '% ' + tail) : cleanLine(line)
  }) as ScreenReading
}

function alignUniqueReadings (
  primary: string[], alternate: string[], category: ItemCategory, expectedMods: ScreenModifierContext
): ScreenReading[] | undefined {
  if ([...primary, ...alternate].some(screenModHeading)) return
  const keyFor = (line: string, repair: boolean): string => {
    const field = findField(line)
    if (field) return 'field:' + field.name
    const match = matchesModifier(line, category, ModifierType.Explicit)
    if (match) return 'stat:' + match.stat.ref
    const recovered = repair ? recoverScreenMod(line, ModifierType.Explicit, category, expectedMods) : undefined
    return recovered && !recovered.missingRoll && !recovered.needsConfirmation ? keyFor(recovered.text, false) : ''
  }
  const initialKeys = primary.map(line => keyFor(line, true))
  const retryKeys = alternate.map(line => keyFor(line, false))
  const pairs = initialKeys.flatMap((key, index) => {
    const other = retryKeys.indexOf(key)
    return key && other >= 0 && initialKeys.lastIndexOf(key) === index && initialKeys.indexOf(key) === index &&
      retryKeys.lastIndexOf(key) === other ? [[index, other] as const] : []
  })
  if (pairs.length < 3 || !pairs.some(([i, j]) => i !== j) ||
      pairs.some(([, j], index) => index > 0 && j <= pairs[index - 1][1])) return

  const rows: ScreenReading[] = []
  let previous = -1
  let otherPrevious = -1
  for (const [i, j] of [...pairs, [primary.length, alternate.length]]) {
    const first = primary.slice(previous + 1, i)
    const second = alternate.slice(otherPrevious + 1, j)
    if (first.length === second.length) {
      rows.push(...first.map((line, index): ScreenReading => [line, second[index], '']))
    } else {
      rows.push(...first.map((line): ScreenReading => [line, '', '']))
      const betweenAnchors = previous >= 0 && i < primary.length
      for (const [index, line] of second.entries()) {
        const key = retryKeys[otherPrevious + 1 + index]
        if (key && !initialKeys.includes(key) && (betweenAnchors || key.startsWith('field:'))) {
          rows.push(['', line, ''])
        }
      }
    }
    if (i < primary.length) rows.push([primary[i], alternate[j], ''])
    previous = i
    otherPrevious = j
  }
  return rows
}

function numericReading (line: string): string {
  const numbers = line.replace(/\(\s*[\d.,%]+\s*(?:-\s*[\d.,%]+)?\s*\)/g, '')
    .match(/(?<![\p{L}\d])[+-]?\d+(?:[.,]\d+)?/gu)
  return numbers?.map(value => Number(value.replace(',', '.'))).join('/') ?? ''
}

function compareReadings (
  line: string, readings: ScreenReading, readValue: (line: string) => string | undefined
): { line: string, uncertain: boolean } {
  const value = readValue(line)
  if (value == null) return { line, uncertain: false }
  const [primary, alternate, targeted] = readings.map(candidate => candidate && readValue(candidate))
  if (targeted && (primary === targeted || alternate === targeted)) {
    return { line: value === targeted ? line : readings[2], uncertain: false }
  }
  return { line, uncertain: [primary, alternate, targeted].some(other => Boolean(other && other !== value)) }
}

function compareStatRoll (
  line: string, readings: ScreenReading, category: ItemCategory | undefined, type: ModifierType, inferType: boolean
): string {
  if (!numericReading(line) || !readings.some(candidate => candidate && normalize(candidate) !== normalize(line))) return line
  const match = (text: string) => matchesModifier(text, category, type) ??
    (inferType ? inferScreenModifier({ string: text, unscalable: false }, category)?.stat : undefined)
  const original = match(line)
  if (!original) return line
  const result = compareReadings(line, readings, text => {
    const candidate = match(text)
    const numbers = numericReading(text)
    return candidate?.stat.ref === original.stat.ref && numbers
      ? JSON.stringify([numbers, candidate.roll?.value])
      : undefined
  })
  return result.line + (result.uncertain ? SCREEN_UNCERTAIN_ROLL : '')
}

function recoverModifierReading (
  readings: ScreenReading, foreground: string | null | undefined,
  types: ModifierType[], category: ItemCategory | undefined, expectedMods: ScreenModifierContext = new Map(),
  followsHeading = false, affixProfile?: string
) {
  const recovered = new Map<string, RecoveredScreenMod | undefined>()
  let result: { type: ModifierType, text: string } | undefined
  for (const type of types) {
    const alternatives = [...readings, foreground ?? ''].map(line => {
      const cacheKey = JSON.stringify([type, line])
      if (!recovered.has(cacheKey)) {
        recovered.set(cacheKey, recoverScreenMod(line, type, category, expectedMods, followsHeading, affixProfile))
      }
      return recovered.get(cacheKey)
    })
    const candidates = alternatives.filter(entry => entry != null)
    const chosen = candidates.find(entry => !entry.missingRoll) ?? candidates[0]
    if (!chosen) continue
    if (result || candidates.some(entry => entry.ids.join() !== chosen.ids.join())) return
    const counts = alternatives.slice(0, 3).reduce((counts, entry) => {
      const value = entry && !entry.missingRoll ? numericReading(entry.text) : ''
      if (value) counts.set(value, (counts.get(value) ?? 0) + 1)
      return counts
    }, new Map<string, number>())
    const confirmed = [...counts.values()].some(count => count >= 2)
    if (chosen.needsConfirmation && !confirmed) continue
    const rewritten = alternatives.slice(0, 3).map(entry => entry?.text ?? '') as ScreenReading
    const value = numericReading(chosen.text)
    const possibleConflict = !confirmed && value && [...readings, foreground ?? ''].some((line, index) => {
      if (alternatives[index] && index < 3) return false
      const other = numericReading(line)
      return other && value !== other && looksLikeSameScreenMod(chosen.text, line)
    })
    const uncertain = chosen.missingRoll || possibleConflict ||
      (!confirmed && outsideScreenModRange(chosen, type, category, expectedMods))
    result = {
      type,
      text: uncertain
        ? chosen.text + SCREEN_UNCERTAIN_ROLL
        : compareStatRoll(chosen.text, rewritten, category, type, false)
    }
  }
  return result
}

function recoverWrappedModifier (
  readings: ScreenReading[],
  first: number,
  category: ItemCategory | undefined,
  type: ModifierType,
  inferType: boolean
): string[] | undefined {
  const rows = readings.slice(first, first + SCREEN_STAT_LINE_LIMIT)
  if (rows.length < 2) return

  const match = (lines: string[]) => {
    const text = lines.join('\n')
    const unscalable = text.endsWith(screenUnscalable)
    const input = { string: unscalable ? text.slice(0, -screenUnscalable.length) : text, unscalable }
    const stat = tryParseTranslation(input, type, category, true)
    return stat ? { type, stat } : inferType ? inferScreenModifier(input, category) : undefined
  }
  if (rows[0].some(line => line && match([line]))) return

  let variants: string[][] = [[]]
  for (const [offset, row] of rows.entries()) {
    const choices = [...new Set(offset === 0 ? row.flatMap(line => [line, ...modifierIconReadings(line)]) : row)].filter(line => line && !screenModHeading(line) &&
      !line.startsWith('{') && !(category === ItemCategory.Flask && isFlaskHelp(line)) && !tooltipLabels.test(line))
    if (!choices.length) break
    variants = variants.flatMap(lines => choices.map(line => [...lines, line]))
    if (offset === 0) continue
    // Accept a stitched reading only when all compatible readings agree on the
    // modifier. If only the numbers differ, show it as a filter to review.
    let recovered: { key: string, lines: string[] } | undefined
    let uncertain = false
    for (const lines of variants) {
      const found = match(lines)
      if (!found) continue
      const key = JSON.stringify([found.type, found.stat.stat.ref])
      if (recovered && recovered.key !== key) return
      if (recovered && numericReading(recovered.lines.join('\n')) !== numericReading(lines.join('\n'))) uncertain = true
      recovered ??= { key, lines }
    }
    if (recovered) {
      return uncertain
        ? [...recovered.lines.slice(0, -1), recovered.lines.at(-1)! + SCREEN_UNCERTAIN_ROLL]
        : recovered.lines
    }
  }
}

function separatedImplicit (
  screen: ScreenItem, readings: ScreenReading[], category: ItemCategory | undefined, expected: ScreenModifierContext
): number | undefined {
  if (!category || !screen.sectionStarts) return
  const sections = screen.sectionStarts
  const implicitReading = (line: string) => {
    if (matchesModifier(line, category, ModifierType.Implicit)) return true
    if (!expected.size) return false
    const repaired = recoverScreenMod(line, ModifierType.Implicit, category, expected)
    return Boolean(repaired && expected.has(repaired.ref) && !repaired.missingRoll &&
      !outsideScreenModRange(repaired, ModifierType.Implicit, category, expected))
  }
  let start = screen.linesBeforeRequirements ?? readings.findIndex((row, index) =>
    sections[index] && row.some(implicitReading) &&
    readings.slice(0, index).every(before => before.every(line => !line || isRequirementLine(line) || findField(line))))
  if (start < 0) return
  for (let end = start + 1; end < readings.length; end++) {
    if (!screen.sectionStarts[end]) continue
    const group = readings.slice(start, end)
    if (group.every(row => row.some(line => enchantment(line, category)))) {
      start = end
      continue
    }
    if (group.some(row => row.some(screenModHeading)) || end - start > 4) return
    if (!group.every((row, offset) => !screen.fracturedLines?.[start + offset] &&
        !screen.paleBlueLines?.[start + offset] && !screen.foulbornLines?.[start + offset] &&
        row.some(implicitReading))) return
    // A separate explicit block corroborates that this is a base implicit section.
    for (let index = end; index < readings.length && (index === end || !screen.sectionStarts[index]); index++) {
      if (screen.fracturedLines?.[index] || screen.paleBlueLines?.[index] || screen.foulbornLines?.[index]) return
      const heading = readings[index].map(screenModHeading).find(Boolean)
      if (heading) return parseModInfoLine(heading, true).type === ModifierType.Explicit ? start : undefined
      if (readings[index].some(line => matchesModifier(line, category, ModifierType.Explicit))) return start
    }
    return
  }
}

function eldritchHeading (heading: string) {
  const match = /^(eater of worlds|searing exarch) (.+) \((lesser|greater|grand|exceptional|exquisite|perfect)\)$/.exec(heading)
  if (!match) return
  const modifierLabel = match[2].replace(/[/|]/g, 'i').replace(/[^a-z]/g, '')
  if (distance(modifierLabel, 'implicitmodifier') > 4) return
  const influence = match[1] === 'eater of worlds' ? 'Eater of Worlds' : 'Searing Exarch'
  const rank = match[3][0].toUpperCase() + match[3].slice(1)
  return ['{ ', influence, ' Implicit Modifier (', rank, ') }'].join('')
}

function repairedFracturedHeading (heading: string) {
  const match = /^([\p{L} ]+)\s+(prefix|suffix)\s+modifier\b.*\btier\s*[:.]\s*\d+/u.exec(heading)
  if (!match) return
  const key = match[1].normalize('NFKD').replace(/[^a-z]/g, '')
  if (/^fr[a-z]{4,8}d$/.test(key) && distance(key, 'fractured') <= 4) {
    return match[2] === 'prefix' ? 'Fractured Prefix Modifier' : 'Fractured Suffix Modifier'
  }
}

function affixHeading (text: string, repair: boolean) {
  return ['prefix', 'suffix'].find(name => text === name ||
    (repair && text.length >= 4 && text.startsWith(name.slice(0, 2)) && distance(text, name) <= 3))
}

function craftedHeading (heading: string) {
  const match = /^(master\s+)?(craft[\p{L}]{1,3})\s+([\p{L}]+)\s+modifier\b/u.exec(heading)
  if (!match || distance(match[2], 'crafted') > 1) return
  const affix = affixHeading(match[3], Boolean(match[1] && match[2] === 'crafted'))
  if (affix) return affix === 'prefix' ? 'Master Crafted Prefix Modifier' : 'Master Crafted Suffix Modifier'
}

function repairedHeading (heading: string) {
  const quote = heading.indexOf('"')
  const affixDetails = quote < 0 ? '' : heading.slice(quote)
  const namedSuffix = /^"\s*of\s*/.test(affixDetails) && /\(t[i/]/.test(affixDetails)
  const label = (quote < 0
    ? heading.split(/\s+(?=(?:elemental|defences|physical|attack|fire|cold|gem|damage|ailment|resistance)\s*(?:,|$))/, 1)[0]
    : heading.slice(0, quote)).normalize('NFKD')
    .replace(/[/|]/g, 'i').replace(/€/g, 'e').replace(/[^a-z0-9]/g, '')
  let hasModifierLabel = false
  for (let offset = Math.max(0, label.length - 10); offset <= label.length - 5; offset++) {
    const prefix = label.slice(0, offset)
    const modifier = label.slice(offset).replace(/0/g, 'o')
    if (distance(modifier, 'modifier') > 3) continue
    if (quote < 0 && /^[mwo]/.test(modifier)) {
      if (prefix.length >= 13 && distance(prefix, 'corruptionimplicit') <= 3) return 'Corruption Implicit Modifier'
      if (prefix.length >= 4 && prefix.length <= 7 && distance(prefix, 'unique') <= 2) return 'Unique Modifier'
    }
    if (!modifier.startsWith('m')) continue
    hasModifierLabel = true
    if (quote < 0) {
      if (prefix.length >= 6 && distance(prefix, 'implicit') <= 2) return 'Implicit Modifier'
      continue
    }
    const crafted = prefix.startsWith('master') && distance(prefix.slice(0, -6), 'mastercrafted') <= 3
    const affix = affixHeading(crafted ? prefix.slice(-6) : prefix, true) ??
      (prefix.startsWith('pre') && distance(prefix, 'prefix') <= 3 ? 'prefix' : undefined) ??
      (namedSuffix && (!prefix || (prefix.length >= 3 && distance(prefix.slice(-6), 'suffix') <= 4)) ? 'suffix' : undefined)
    if (affix) return (crafted ? 'Master Crafted ' : '') + (affix === 'prefix' ? 'Prefix Modifier' : 'Suffix Modifier')
  }
  if (hasModifierLabel && /^"[^"]+"\s*\(tier\s*[:.;]/.test(affixDetails)) return 'Modifier'
}

function screenModHeading (line: string): string | undefined {
  const heading = normalize(line.replace(/^[^\p{L}\d/]+/u, '')
    .replace(/^[a-z\d]{1,2}[,;:'")\]]\s+(?=unique\b)/i, '')
    .replace(/\s*\}$/, '').split(/—|--|\s+-\s+/, 1)[0])
  const eldritch = eldritchHeading(heading)
  if (eldritch) return eldritch
  if (/^enchant(?:ment)?(?: modifier)?$/.test(heading)) return SCREEN_ENCHANT_HEADER
  if (/^synthesi[sz]ed implicit modifier$/.test(heading)) return SCREEN_SYNTHESISED_HEADER

  const header = craftedHeading(heading) ?? HeaderTypes.find(text => {
    const key = normalize(text)
    return heading === key || heading.startsWith(key + ' ') || heading.startsWith(key + '—')
  }) ?? repairedFracturedHeading(heading) ?? repairedHeading(heading) ?? taggedModHeading(line, heading)
  if (!header) return
  const tierMatch = /\bt(?:i[eé]|\/[fe])r\s*[:.;']\s*(\d{1,2})(?:(\s*\))|(?=['"]?\s*$))/i.exec(heading)
  const tier = tierMatch && (tierMatch[1].length === 1 || tierMatch[2]) ? tierMatch[1] : undefined
  return `{ ${header}${tier ? ` "" (Tier: ${tier})` : ''} }`
}

function taggedModHeading (line: string, heading: string): string | undefined {
  // Advanced headings end in a comma-separated list of modifier tags.
  // The surviving type or label distinguishes them from modifier text.
  const tags = /\b(?:elemental|damage|defences|attribute|mana|caster|attack|ailment)\s*,\s*[\p{L}]/iu.exec(line)
  const label = (tags ? normalize(line.slice(0, tags.index)) : heading).normalize('NFKD')
    .replace(/[/|]/g, 'i').replace(/[^a-z0-9]/g, '').replaceAll('0', 'o')
  if (tags && /^corruption.{4,24}mod[i\w]{3,7}$/.test(label)) return 'Corruption Implicit Modifier'
  if (tags && /^unique[a-z]{5,10}$/.test(label)) return 'Unique Modifier'
  if (!tags && !/modifier$/i.test(heading)) return
  const end = label.match(/mod[a-z]{3,7}$/)?.[0]
  if (!end || distance(end, 'modifier') > 3) return
  const prefix = label.slice(0, -end.length)
  if (prefix.length >= 4 && prefix.length <= 7 && distance(prefix, 'unique') <= 3) return 'Unique Modifier'
  // A clearly legible modifier label plus tags still marks a boundary even
  // when the type itself is too damaged to infer safely.
  if (tags && end === 'modifier' && prefix.length >= 4) return 'Modifier'
}

const screenHeadingTier = / "" \(Tier: \d+\)(?= \}$)/

function screenModHeadingFromReadings (readings: readonly string[]) {
  const headings = readings.map(screenModHeading).filter(heading => heading != null)
  const primary = headings[0]
  if (primary == null || headings.length === 1) return primary

  const type = primary.replace(screenHeadingTier, '')
  const tiered = headings.filter(heading =>
    heading !== type && heading.replace(screenHeadingTier, '') === type)
  return new Set(tiered).size === 1 ? tiered[0] : type
}

type ItemIndex = { exact: Map<string, BaseType[]>; compact: Map<string, BaseType[]> }
const itemIndexes = new Map<BaseType['namespace'], ItemIndex>()
const compactName = (text: string) => normalize(text).replace(/\s/g, '')

let previousItemIterator = ITEMS_ITERATOR
function knownItem (namespace: BaseType['namespace'], name: string) {
  if (ITEMS_ITERATOR !== previousItemIterator) {
    itemIndexes.clear()
    previousItemIterator = ITEMS_ITERATOR
  }
  let index = itemIndexes.get(namespace)
  if (!index) {
    index = { exact: new Map(), compact: new Map() }
    for (const item of ITEMS_ITERATOR(`"namespace":"${namespace}"`)) {
      for (const [key, map] of [[normalize(item.name), index.exact], [compactName(item.name), index.compact]] as const) {
        const matches = map.get(key)
        if (matches) matches.push(item)
        else map.set(key, [item])
      }
    }
    itemIndexes.set(namespace, index)
  }
  const exact = index.exact.get(normalize(name))
  if (exact) return exact

  // Only repair spacing if every matching variant has the same display name.
  const matches = index.compact.get(compactName(name))
  return matches?.every(item => normalize(item.name) === normalize(matches[0].name)) ? matches : []
}

function recoverUniqueHeading (titles: string[], bases: BaseType[], headingOnly = false): BaseType | undefined {
  const base = bases[0]?.refName
  if (!base || bases.some(item => item.refName !== base)) return

  const headingKey = (title: string) => normalize(title).normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '')
  const readings = [...new Set(titles.map(headingKey).filter(title => title.length >= 8))]
  if (!readings.length) return

  let match: BaseType | undefined
  for (const candidate of ITEMS_ITERATOR('"base":' + JSON.stringify(base), ['"namespace":"UNIQUE"'])) {
    if (candidate.unique?.base !== base) continue
    const name = headingKey(candidate.name)
    const similar = readings.filter(title => {
      const length = Math.min(title.length, name.length)
      return length >= 8 && distance(title, name) <= (!headingOnly && length >= 12 ? 2 : 1)
    })
    if (similar.length < (headingOnly ? 2 : 1)) continue
    if (match && match.refName !== candidate.refName) return
    match = candidate
  }
  return match
}

const orbShardNames = ['Alteration', 'Transmutation', 'Alchemy']
const shardRecipe = /^[a-z0-9]{0,2}stackof20shardsbecomesanorbof([a-z0-9]*)$/
const shardKey = (text: string) => text.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '')

function recoverCurrencyHeading (screen: ScreenItem, title: string, readings: ScreenReading[]): BaseType | undefined {
  const lookup = (line: string) => knownItem('ITEM', line.replace(/^[^\p{L}]+|[^\p{L}\d]+$/gu, ''))
    .find(item => item.exchangeable)
  if (screen.kind === 'other' && !screen.baseType &&
      readings.slice(0, 6).some(row => row.some(line => neutralItemFooter.test(line)))) {
    const titles = [screen.alternateTitle, screen.targetedTitle].flatMap(name => name ? lookup(name) ?? [] : [])
    if (new Set(titles.map(item => item.refName)).size === 1) return titles[0]
  }
  if (screen.kind !== 'currency') return
  const stackAt = readings.findIndex(row => row.some(line => stackSize.test(line)))
  const top = readings.slice(0, stackAt === -1 ? 2 : Math.min(stackAt, 2)).flat()
  const alternate = screen.alternateTitle && lookup(screen.alternateTitle)
  if (alternate) return alternate
  const titles = new Map<string, BaseType>()
  for (const line of top) {
    const item = lookup(line)
    if (item) titles.set(item.refName, item)
  }
  if (titles.size === 1) return titles.values().next().value
  if (titles.size === 0) return recoverScreenShard(screen, title, readings)
}

function recoverScreenShard (screen: ScreenItem, title: string, readings: ScreenReading[]) {
  const firstRows = readings.slice(0, 7)
  const recipeReadings = [firstRows.map(([primary]) => primary).filter(Boolean),
    firstRows.map(([primary, alternate]) => alternate || primary).filter(Boolean)]
  let hasRecipe = false
  const matches = new Set<string>()
  for (const rows of recipeReadings) {
    for (let index = 0; index < rows.length; index++) {
      for (let length = 1; length <= 3 && index + length <= rows.length; length++) {
        const recipe = shardRecipe.exec(shardKey(rows.slice(index, index + length).join(' ')))
        if (!recipe) continue
        hasRecipe = true
        const orb = recipe[1].replace(/^\d+/, '').replaceAll('0', 'o').replaceAll('5', 's')
        for (const name of orbShardNames) {
          const key = name.toLowerCase()
          // With the full recipe present, a distinctive opening can confirm a damaged orb name.
          if (orb === key || (orb.startsWith(key.slice(0, 5)) && Math.abs(orb.length - key.length) <= 1 &&
              distance(orb, key) <= 4)) matches.add(name)
        }
      }
    }
  }
  if (hasRecipe || firstRows.some(row => row.some(line => stackSize.test(line)))) {
    const titles = [title, screen.alternateTitle ?? '', ...firstRows.slice(0, 2).flat()].map(shardKey)
    for (const name of orbShardNames) {
      const key = shardKey(name + ' Shard')
      if (titles.some(heading => distance(heading, key) <= 2)) matches.add(name)
    }
  }
  if (matches.size === 1) return knownItem('ITEM', [...matches][0] + ' Shard')[0]
}

function titlePhrases (title: string): Set<string> {
  const words = normalize(title).replace(/\bf\s*[li|]\s*a\s*s\s*k\b/gi, 'flask').split(' ')
  const phrases = new Set<string>()
  for (const [start] of words.entries()) {
    let phrase = ''
    for (const word of words.slice(start)) {
      phrase += word
      phrases.add(phrase)
    }
  }
  return phrases
}

function repairFlaskBase (titles: Set<string>[], items: BaseType[]): BaseType | undefined {
  const names = titles.flatMap(title => [...title])
    .filter(phrase => phrase.length >= 8 && distance(phrase.slice(-5), 'flask') <= 1)
  if (!names.length) return
  const candidates = items.filter(item => item.craftable?.category === ItemCategory.Flask)
    .map(item => {
      const name = compactName(item.name)
      return { item, edits: Math.min(...names.map(candidate => distance(candidate, name))) }
    })
    .filter(({ edits }) => edits <= 2)
    .sort((left, right) => left.edits - right.edits)
  if (candidates[0] && candidates[0].edits !== candidates[1]?.edits) return candidates[0].item
}

function repairFracturedBase (titles: Set<string>[], items: BaseType[]): BaseType | undefined {
  const phrases = titles.flatMap(title => [...title]).filter(phrase => phrase.length >= 10)
  const matches = items.filter(item => {
    const name = compactName(item.name)
    return name.length >= 10 && phrases.some(phrase => Math.abs(phrase.length - name.length) <= 1 && distance(phrase, name) <= 1)
  })
  if (matches[0] && matches.every(item => item.refName === matches[0].refName)) return matches[0]
}

function findElementalFlaskBuff (readings: ScreenReading[]) {
  for (const [name, element] of elementalFlasks) {
    const start = readings.slice(0, 6).findIndex((row, index) =>
      row.some(line => labelKey(line) === '+5%tomaximum' + element + 'resistance') &&
      readings[index + 1]?.some(line => labelKey(line) === '+40%to' + element + 'resistance'))
    if (start >= 0) return { name, start }
  }
}

const visceraSlot = /^(head|torso|upper limb|lower limb)$/i
const visceraHelp = /\bw[i1l/|]ckerman\b|\btake this to the w[i1l/|]?ck[e3]rman\b|\btown or hideout\b|\bto attach it\W*$/i
const visceraModRefs = new Map([
  ['Spiked Carapace', new Set(['Reflects # Cold Damage to Melee Attackers'])]
])

function visceraItemText (screen: ScreenItem, titles: string[], readings: ScreenReading[]): string {
  const matches = titles.map(findViscera).filter(match => match != null)
  const slots = new Set(readings.slice(0, 2).flat().map(line => line.toLowerCase()).filter(line => visceraSlot.test(line)))
  const slot = slots.size === 1 ? slots.values().next().value : undefined
  const footers = [0, 1, 2].map(column => readings.findIndex(row => visceraHelp.test(row[column])))
  const hasFooter = footers.some(index => index >= 0)
  if (screen.kind !== 'viscera' && (!slot || !hasFooter || !matches.length)) return ''
  if (!matches.length && slot && hasFooter) {
    for (const title of titles) {
      const recovered = recoverVisceraHeading(title, slot)
      if (recovered) matches.push(recovered)
    }
  }
  const item = matches[0]
  if (!item || matches.some(match => match.name !== item.name)) return ''

  const category = ItemCategory.Viscera
  const type = ModifierType.Implicit
  const mods: string[] = []
  const expectedMods: ScreenModifierContext = new Map(
    [...visceraModRefs.get(item.base) ?? []].map(ref => [ref, null]))
  // Sentry's alternate readings can contain a modifier on a row where the primary reading has the footer.
  const body = readings.map((row, index) => row.map((line, column) =>
    footers[column] >= 0 && index >= footers[column] ? '' : line.replace(/(?<=\d)\/[0o](?=\s+\p{L})/giu, '%')) as ScreenReading)
  let itemLevel: string | undefined
  const last = body.findLastIndex(row => row.some(Boolean))
  for (let index = 0; index <= last; index++) {
    const row = body[index]
    if (row.some(line => visceraSlot.test(line) || Boolean(screenModHeading(line)))) continue
    const levels = new Set(row.flatMap(line => {
      const match = /^item level:\s*(\d+)$/i.exec(line)
      return match ? [match[1]] : []
    }))
    if (levels.size) {
      if (levels.size === 1 && !itemLevel) itemLevel = levels.values().next().value
      continue
    }
    const foreground = footers[0] < 0 || index < footers[0] ? cleanLine(screen.foregroundLines?.[index] ?? '') : ''
    const recognized = [...row, foreground].find(line => line && matchesModifier(line, category, type))
    if (recognized) {
      mods.push(compareStatRoll(recognized, row, category, type, false))
    } else {
      const wrapped = recoverWrappedModifier(body, index, category, type, false)
      if (wrapped) {
        mods.push(...wrapped)
        index += wrapped.length - 1
      } else {
        const repaired = recoverModifierReading(row, foreground, [type], category, expectedMods)
        const line = repaired?.text ?? row.find(line => line.length >= 3)
        if (line && (repaired || screen.foregroundLines?.[index] !== '')) mods.push(line)
      }
    }
  }

  const sections = [`Item Class: Viscera\nRarity: Normal\n${item.name}`]
  if (itemLevel) sections.push('Item Level: ' + itemLevel)
  if (mods.length) sections.push('{ Implicit Modifier }\n' + mods.join('\n'))
  return sections.join('\n--------\n')
}

export function screenItemText (screen: ScreenItem): string {
  const title = screen.title.trim().replaceAll('’', "'")
  const foulbornPrefix = /^foul\s*born\s+/i
  const titles = [title, screen.alternateTitle ?? '', screen.targetedTitle ?? '']
  const foulborn = titles.some(name => foulbornPrefix.test(name))
  const bases = [screen.baseType, screen.alternateBaseType].flatMap(name =>
    name ? knownItem('ITEM', name.trim().replaceAll('’', "'")) : [])
  const mapTiers = new Set([screen.baseType, screen.alternateBaseType].flatMap(label => {
    const match = /^map\s+\(?tier\s+([1-9]\d?)\)?$/i.exec(label?.trim() ?? '')
    return match ? [match[1]] : []
  }))
  const unnamedMap = screen.kind === 'other' && !screen.baseType && !screen.alternateBaseType
    ? /^map\s+\(tier ([1-9]|1[0-7])\)$/i.exec(title)?.[1] : undefined
  const unnamedMapLevel = unnamedMap ? String(Number(unnamedMap) + 67) : undefined
  const confirmedMap = unnamedMapLevel && screen.lines.some((line, index) =>
    new RegExp('^(?:monster )?level:\\s*' + unnamedMapLevel + '$', 'i').test(line.trim()) &&
    screen.foregroundLines?.[index]?.trim() === unnamedMapLevel)
  const mapTier = screen.kind === 'rare' && mapTiers.size === 1 ? mapTiers.values().next().value
    : confirmedMap ? unnamedMap : undefined
  let readings = screen.lines.map((raw, index) =>
    cleanReadings([raw, screen.alternateLines?.[index] ?? '', screen.targetedLines?.[index] ?? '']))
  if (screen.kind === 'viscera') return visceraItemText(screen, titles, readings)
  if (screen.kind === 'other') {
    const viscera = visceraItemText(screen, titles, readings)
    if (viscera) return viscera
  }
  const hasFracturedReading = screen.fracturedLines?.some(Boolean) ||
    readings.some(row => row.some(line => /\bfractured\s+(prefix|suffix)\s+modifier\b/i.test(line) ||
      repairedFracturedHeading(normalize(line))))
  const flaskBody = readings.some(row => row.some(line => flaskProperties.test(line)))
  const elementalBuff = flaskBody ? findElementalFlaskBuff(readings) : undefined
  const magicFlaskAffix = flaskBody && readings.some(row => row.some(line => gainChargesOnHit.test(line)))
  let rarity: string
  let uniqueRef: string | undefined
  let fixedStats: string[] = []
  let name: string
  let base: string | undefined
  const cards = knownItem('DIVINATION_CARD', title)
  const gems = knownItem('GEM', title)
  const gem = gems[0] ?? (screen.kind === 'gem'
    ? titles.slice(1).map(name => knownItem('GEM', name)[0]).find(Boolean)
    : undefined)
  const uniqueTitles = titles.map(name => name.replace(foulbornPrefix, ''))
  const uniques = knownItem('UNIQUE', uniqueTitles[0])
  if (cards[0]) {
    rarity = 'Divination Card'
    name = cards[0].name
  } else if (gem) {
    rarity = 'Gem'
    name = gem.name
  } else if (screen.kind === 'unique' || uniques.length > 0) {
    const candidates = uniques.length ? uniques : uniqueTitles.slice(1).flatMap(name => knownItem('UNIQUE', name))
    const exact = bases.length ? candidates.find(item => item.unique?.base === bases[0].refName) : candidates[0]
    const headingOnly = !readings.some(row => row.some(Boolean))
    const paired = bases.length > 0 && bases.every(item => item.refName === bases[0].refName)
    const exactUnique = !headingOnly || paired ? exact : undefined
    const unique = exactUnique ?? (screen.kind === 'unique' && !candidates.length
      ? recoverUniqueHeading(uniqueTitles, bases, headingOnly) : undefined)
    if (!unique?.unique) return ''
    rarity = 'Unique'
    name = foulborn ? 'Foulborn ' + unique.name : unique.name
    uniqueRef = unique.refName
    fixedStats = unique.unique.fixedStats ?? []
    base = ITEM_BY_REF('ITEM', unique.unique.base)?.[0]?.name
    if (!base) return ''
  } else if (confirmedMap) {
    rarity = 'Normal'
    name = `Map (Tier ${mapTier})`
  } else if (screen.kind === 'rare') {
    const matchingBase = bases[0] ?? (!mapTier && title.length >= 5
      ? recoverRareBase([screen.baseType, screen.alternateBaseType])
      : undefined)
    if (!matchingBase && !mapTier) return ''
    rarity = 'Rare'
    name = title.toLowerCase().replace(/\b\p{L}/gu, char => char.toUpperCase())
    base = mapTier ? `Map (Tier ${mapTier})` : matchingBase.name
  } else {
    const exact = knownItem('ITEM', title)[0] ?? recoverCurrencyHeading(screen, title, readings) ??
      (screen.kind === 'currency' ? knownItem('ITEM', screen.targetedTitle ?? '').find(item => item.exchangeable) : undefined)
    if (exact) {
      if (screen.kind === 'currency' || exact.exchangeable) rarity = 'Currency'
      else {
        rarity = (magicFlaskAffix && exact.craftable?.category === ItemCategory.Flask) ||
        (screen.kind === 'magic' && hasFracturedReading) ? 'Magic' : 'Normal'
      }
      name = exact.name
    } else if (screen.kind === 'magic' || flaskBody) {
      // Colour alone cannot reliably distinguish a magic flask on a compressed stream.
      const flaskOnly = screen.kind !== 'magic'
      const items = Array.from(ITEMS_ITERATOR('"namespace":"ITEM"'))
        .filter(item => item.craftable && (!flaskOnly || item.craftable.category === ItemCategory.Flask))
        .sort((left, right) => right.name.length - left.name.length)
      const phrasesByTitle = titles.map(titlePhrases)
      let item = phrasesByTitle.map(phrases => items.find(base => phrases.has(compactName(base.name)))).find(Boolean)
      if (!item && (flaskBody || screen.kind === 'magic')) {
        const repaired = repairFlaskBase(phrasesByTitle, items)
        if (repaired && (!elementalBuff || elementalBuff.name === repaired.name)) item = repaired
        if (!item && elementalBuff && magicFlaskAffix && (screen.kind === 'magic' || screen.kind === 'other')) {
          // A missed title can start at the charge counter. Match both fixed
          // elemental buffs and require evidence of a magic flask.
          item = knownItem('ITEM', elementalBuff.name)[0]
        }
      }
      if (!item && !flaskBody && hasFracturedReading) item = repairFracturedBase(phrasesByTitle, items)
      if (!item) return ''
      rarity = 'Magic'
      name = item.name
    } else {
      return ''
    }
  }

  const sections: string[][] = [[
    `Item Class: ${rarity === 'Currency' ? 'Stackable Currency' : rarity === 'Gem' ? 'Skill Gems' : 'Items'}`,
    `Rarity: ${rarity}`, name, ...(base ? [base] : [])
  ]]
  const itemBase = knownItem('ITEM', base ?? name)[0]
  const category = mapTier ? ItemCategory.Map : itemBase?.craftable?.category
  const context = screenModifierContext(itemBase?.refName ?? '', uniqueRef)
  const explicitMods = new Map(context.explicit)
  for (const ref of fixedStats) {
    if (!explicitMods.has(ref)) explicitMods.set(ref, null)
  }
  const flask = category === ItemCategory.Flask
  // Older reports can contain OCR passes with dropped rows and no alignment metadata.
  if (rarity === 'Unique' && category && !flask && screen.alternateLines?.length &&
      screen.alternateLines.length !== screen.lines.length && !screen.sectionStarts &&
      screen.linesBeforeRequirements == null && !screen.targetedLines?.some(Boolean) &&
      !screen.foregroundLines?.length && !screen.fracturedLines?.length && !screen.paleBlueLines?.length &&
      !screen.foulbornLines?.length &&
      (!screen.alternateTitle || labelKey(screen.alternateTitle) === labelKey(name))) {
    readings = alignUniqueReadings(readings.map(([line]) => line), screen.alternateLines.map(line => cleanLine(line ?? '')),
      category, explicitMods) ?? readings
  }
  const endOfFlaskProperties = screen.linesBeforeRequirements ??
    readings.findIndex(row => row.some(isRequirementLine))
  const properties: string[] = []
  const mods: string[] = []
  const enchants: string[] = []
  const crafted: string[] = []
  const gear = ['Rare', 'Magic', 'Normal', 'Unique'].includes(rarity)
  const categoryKey = gear && category ? labelKey(category) : ''
  const cleanReading = rarity === 'Gem'
    ? (candidate: string) => candidate.replace(gemLevelLabel, 'Level: ')
    : category === ItemCategory.ClusterJewel ? cleanClusterGrant
      : confirmedMap ? (line: string) => cleanMapProperty(line.replace(/^level:/i, 'Monster Level:'))
        : category === ItemCategory.Map ? cleanMapProperty : undefined
  const implicitStart = gear ? separatedImplicit(screen, readings, category, context.implicit) : undefined
  let modType = ModifierType.Explicit
  let hasHeading = false
  let headingNeedsStat = false
  let inferredFractured = false
  for (let index = 0; index < readings.length; index++) {
    const row = cleanReading ? readings[index].map(cleanReading) as ScreenReading : readings[index]
    let [line, alternate, targeted] = row
    if (listingPriceFooter.test(line) || (!line && row.some(candidate => listingPriceFooter.test(candidate)))) break
    let foreground = screen.foregroundLines?.[index]
    if (foreground) {
      foreground = cleanLine(foreground)
      if (cleanReading) foreground = cleanReading(foreground)
    }
    if (gear && index < 8 && !mods.length && foreground &&
        row.some(candidate => damagedRequirementLine(candidate, foreground))) continue
    if (gear) {
      const header = screenModHeadingFromReadings([...row, foreground ?? ''])
      if (header) {
        modType = parseModInfoLine(header, true).type
        hasHeading = headingNeedsStat = true
        inferredFractured = false
        mods.push(header)
        continue
      }
      if (index === implicitStart) {
        modType = ModifierType.Implicit
        hasHeading = headingNeedsStat = true
        mods.push('{ Implicit Modifier }')
      } else if (hasHeading && !headingNeedsStat && screen.sectionStarts?.[index]) {
        modType = ModifierType.Explicit
        hasHeading = false
        mods.push('{ Modifier }')
      }
    }
    if (index === 0 && categoryKey.length >= 8 && distance(labelKey(line), categoryKey) === 1) continue
    if (!line.startsWith('{')) {
      const primaryField = findField(line)
      for (const candidate of [alternate, targeted, foreground]) {
        if (candidate && candidate !== line && !recognizedLine(line, category, modType, !hasHeading) &&
            (!primaryField || findField(candidate)?.name === primaryField.name) &&
            recognizedLine(candidate, category, modType, !hasHeading)) {
          line = candidate
          break
        }
      }
    }
    if (!line && gear && /^if you$/i.test(alternate) && !targeted) continue
    if (!line && gear) line = alternate || targeted
    if (!line || categoryLabels.has(labelKey(line)) || isRequirementLine(line)) continue
    if (gear && index === readings.length - 1 && detachedListingPrice.test(line)) continue
    if (stunThresholdHelp.test(line) || spellSuppressionHelp.test(line) ||
        (foreground && spellSuppressionHelp.test(foreground)) || freezeHelp.test(line) ||
        (!row[0] && /^h[o0][huw]\W.{0,12}$/i.test(line) &&
        readings[index - 1]?.some(candidate => stunThresholdStat.test(candidate)) &&
        readings[index + 1]?.some(screenModHeading))) continue
    if (category === ItemCategory.Jewel && row.some(candidate => jewelSocketHelp.test(candidate))) break
    if (category === ItemCategory.AbyssJewel) {
      if (row.some(candidate => abyssSocketHelp.test(candidate))) break
      if (/^\.?abyss$/i.test(line)) continue
    }
    if (category === ItemCategory.ClusterJewel && row.some(candidate =>
      clusterSocketHelp.test(candidate) || clusterSocketPlacement.test(candidate))) break
    if (category === ItemCategory.ClusterJewel &&
        /^if you're going to act like you're better than everyone else, make sure you are\.?\s*\/?$/i.test(line)) continue
    if (category === ItemCategory.Map && (row.some(candidate => mapFooter.test(candidate)) ||
        (row.some(candidate => /\bby us[\p{L}/;]/iu.test(candidate)) &&
          readings[index + 1]?.some(candidate => mapFooter.test(candidate))))) break
    if (!mods.length && properties.length && requirementValues.test(line)) continue
    if (!mods.length && properties.length && row.some(candidate => damagedRequirementLine(candidate))) continue
    if (index < (screen.linesBeforeRequirements ?? 0) && detachedDefence.test(line)) continue
    if (flask && [...row, line].some(isFlaskHelp)) break
    if (flask && (flaskProperties.test(line) || flaskReminder.test(line))) continue
    const stack = line.match(stackSize)
    const field = findField(line)
    const flag = ItemFlags.find(text => normalize(text) === normalize(line))
    if (stack) {
      const value = compareReadings(line, row, candidate => {
        const match = candidate.match(stackSize)
        return match ? `${match[1].replace(/\D/g, '')}/${match[2]}` : undefined
      })
      if (!value.uncertain) {
        const match = value.line.match(stackSize)!
        sections.push([`Stack Size: ${match[1].replace(/\D/g, '')}/${match[2]}`])
      }
    } else if (flag) {
      sections.push([flag])
    } else if (field) {
      const misreadQuality = field.name === 'Quality' && /^8(\d{2})%$/.exec(field.rawValue)
      if (misreadQuality && row.some(candidate => findField(candidate)?.name === 'Quality' &&
          findField(candidate)?.rawValue === `+${misreadQuality[1]}%`)) {
        properties.push(`Quality: +${misreadQuality[1]}%`)
        continue
      }
      const result = compareReadings(line, row, candidate => {
        const property = findField(candidate)
        const value = property?.name === field.name ? fieldValue(field.name, property.rawValue) : undefined
        return value && (field.name === 'Sockets' ? value : numericReading(value))
      })
      const value = fieldValue(field.name, findField(result.line)!.rawValue)
      if (!result.uncertain && value !== undefined) {
        const property = `${field.name}: ${value}`
        if (SectionProperties.includes(field.name)) sections.push([property])
        else properties.push(property)
      }
    } else if (gear && !tooltipLabels.test(line)) {
      if (flask && (index < endOfFlaskProperties ||
          (elementalBuff && elementalBuff.name === (base ?? name) &&
            (index === elementalBuff.start || index === elementalBuff.start + 1)) ||
          (!mods.length && (base ?? name) === 'Basalt Flask' && /\bmore\s+armour\s*$/i.test(line)))) continue
      const allocated = enchantment(line, category)
      if (allocated && !headingNeedsStat) {
        enchants.push(allocated + ENCHANT_LINE)
        continue
      }
      if (allocated && modType === ModifierType.Enchant) line = allocated
      if (!headingNeedsStat && screen.fracturedLines?.[index] && modType !== ModifierType.Fractured &&
          matchesModifier(line, category, ModifierType.Fractured)) {
        if (!inferredFractured) mods.push(SCREEN_FRACTURED_HEADER)
        mods.push(compareStatRoll(line, row, category, ModifierType.Fractured, false))
        inferredFractured = true
        continue
      }
      if (inferredFractured) {
        modType = ModifierType.Explicit
        hasHeading = false
      }
      if (!headingNeedsStat && foulborn && screen.foulbornLines?.[index] &&
          matchesModifier(line, category, ModifierType.Explicit)) {
        mods.push('{ Foulborn Unique Modifier }', compareStatRoll(line, row, category, ModifierType.Explicit, false))
        modType = ModifierType.Explicit
        hasHeading = false
        continue
      }
      if (!headingNeedsStat && screen.paleBlueLines?.[index] &&
          (!hasHeading || modType === ModifierType.Explicit || !matchesModifier(line, category, modType))) {
        const match = inferScreenModifier({ string: line, unscalable: false }, category,
          [ModifierType.Enchant, ModifierType.Crafted])
        if (match?.type === ModifierType.Enchant) {
          enchants.push(compareStatRoll(line, row, category, ModifierType.Enchant, false) + ENCHANT_LINE)
          continue
        }
        if (match?.type === ModifierType.Crafted) {
          crafted.push(compareStatRoll(line, row, category, ModifierType.Crafted, false))
          continue
        }
      }
      // A missing heading must not carry the previous type onto a distinct explicit stat.
      if (!headingNeedsStat && hasHeading && modType !== ModifierType.Explicit &&
          !matchesModifier(line, category, modType) && matchesModifier(line, category, ModifierType.Explicit) &&
          matchesModifier(mods.at(-1) ?? '', category, modType)) {
        mods.push('{ Modifier }')
        modType = ModifierType.Explicit
        hasHeading = false
      }
      const iconReadings = row.map(candidate => {
        const alternatives = modifierIconReadings(candidate)
        return alternatives.length && !matchesModifier(candidate, category, modType)
          ? alternatives.find(rewritten => matchesModifier(rewritten, category, modType)) ?? candidate
          : candidate
      }) as ScreenReading
      const iconRead = iconReadings.find((candidate, i) => candidate !== row[i])
      if (iconRead && !matchesModifier(line, category, modType)) line = iconRead
      const recognized = recognizedLine(line, category, modType, !hasHeading)
      // A grouped currency amount can bleed through below the unique flavour text.
      // Keep rows with foreground text or an advanced modifier heading for recovery.
      if (!recognized && rarity === 'Unique' && mods.length && index === readings.length - 1 &&
          !headingNeedsStat && !foreground && !screen.foulbornLines?.[index] &&
          row.filter(Boolean).every(candidate => /^\d{1,3}(?:,\d{3})+(?:\s+[A-Z0-9])?$/i.test(candidate))) continue
      if (!recognized && !row[0] && !targeted && !foreground && !headingNeedsStat &&
          readings[index + 1]?.some(screenModHeading) &&
          readings[index - 1]?.some(candidate => /(?:\bstun threshold|\bchance to suppress spell damage)$/.test(normalize(candidate)))) continue
      const wrapped = recognized ? undefined : recoverWrappedModifier(readings, index, category, modType, !hasHeading)
      const visible = foreground !== '' || alternate || targeted
      let repaired: ReturnType<typeof recoverModifierReading>
      if (!wrapped && !recognized && visible && category) {
        const types = headingNeedsStat ? [modType]
          : screen.fracturedLines?.[index] ? [ModifierType.Fractured]
            : screen.paleBlueLines?.[index] ? [ModifierType.Enchant, ModifierType.Crafted]
              : [modType]
        const expected = types[0] === ModifierType.Implicit ? context.implicit
          : types[0] === ModifierType.Explicit ? explicitMods : undefined
        repaired = recoverModifierReading(row, foreground, types, category, expected, headingNeedsStat, context.affixProfile)
      }
      if (!wrapped && !recognized && !visible) continue
      if (repaired?.type === ModifierType.Enchant && modType !== ModifierType.Enchant) {
        enchants.push(repaired.text + ENCHANT_LINE)
        continue
      }
      if (repaired?.type === ModifierType.Crafted && modType !== ModifierType.Crafted) {
        crafted.push(repaired.text)
        continue
      }
      if (repaired?.type === ModifierType.Fractured && modType !== ModifierType.Fractured) {
        if (!inferredFractured) mods.push(SCREEN_FRACTURED_HEADER)
        mods.push(repaired.text)
        inferredFractured = true
        continue
      }
      if (!headingNeedsStat && foulborn && screen.foulbornLines?.[index] && repaired?.type === ModifierType.Explicit) {
        mods.push('{ Foulborn Unique Modifier }', repaired.text)
        modType = ModifierType.Explicit
        hasHeading = false
        continue
      }
      if (!mods.length || inferredFractured || mods.at(-2) === '{ Foulborn Unique Modifier }') mods.push('{ Modifier }')
      inferredFractured = false
      headingNeedsStat = false
      if (wrapped) {
        mods.push(...wrapped)
        index += wrapped.length - 1
      } else {
        mods.push(repaired?.text ?? compareStatRoll(line, iconReadings, category, modType, !hasHeading))
      }
    }
  }
  if (properties.length && flask) {
    // The parser reads flask quality from the section containing its charge counter.
    const chargeCounter = screen.lines.map(cleanLine).find(line => /^currently has \d+ charges$/i.test(line))
    if (chargeCounter) {
      const count = /\d+/.exec(chargeCounter)![0]
      properties.push(`Currently has ${count} Charges`)
    }
  }
  if (screen.sixLinked && category && [ItemCategory.BodyArmour, ItemCategory.Bow, ItemCategory.Staff,
    ItemCategory.Warstaff, ItemCategory.TwoHandedAxe, ItemCategory.TwoHandedMace, ItemCategory.TwoHandedSword].includes(category) &&
    !sections.some(section => section[0]?.startsWith('Sockets:'))) sections.push(['Sockets: 6 Linked'])
  if (properties.length) sections.push(properties)
  if (enchants.length) sections.push(enchants)
  if (crafted.length) sections.push([SCREEN_CRAFTED_HEADER, ...crafted])
  if (mods.length > 1) sections.push(mods)
  return sections.map(section => section.join('\n')).join('\n--------\n')
}
