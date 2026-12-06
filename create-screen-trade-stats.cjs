const fs = require('node:fs')
const path = require('node:path')

const source = process.argv[2]
if (!source) throw new Error('Pass an English Path of Exile trade stat catalogue JSON file.')
const directory = path.join(__dirname, 'renderer/public/data/en')
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
const key = text => text.normalize('NFKC').replace(/[’‘]/g, "'").replace(/[‐‑‒–−]/g, '-')
  .replace(/\+#/g, '#').replace(/\s+/g, ' ').trim().toLowerCase()

const bundled = read(path.join(directory, 'stats.ndjson')).trim().split('\n')
  .flatMap(line => {
    const row = JSON.parse(line)
    return row.stats ?? [row]
  })
const knownIds = new Set(bundled.flatMap(stat => Object.values(stat.trade.ids).flat()
  .map(id => id.replace(/^\{[^}]*\}/, '').split('|')[0])))
const knownText = new Set(bundled.flatMap(stat => stat.matchers
  .flatMap(matcher => [matcher.string, matcher.advanced]).filter(Boolean).map(key)))

const { result } = JSON.parse(read(source))
const types = ['explicit', 'implicit', 'crafted', 'fractured', 'enchant']
const output = []
for (const type of types) {
  const group = result.find(group => group.id === type)
  if (!group?.entries.length) throw new Error('Missing official trade stat group: ' + type)
  const matches = new Map()
  for (const { id, text } of group.entries) {
    if (!id.startsWith(type + '.') || !text) continue
    const normalized = key(text)
    const previous = matches.get(normalized)
    matches.set(normalized, previous === undefined ? { id, text } : previous?.id === id ? previous : null)
  }
  for (const [normalized, entry] of matches) {
    if (!entry || knownText.has(normalized) || knownIds.has(entry.id)) continue
    // Dropdown and contextual filters need additional game data to resolve safely.
    const skillEffect = /^explicit\.effect_\d+$/.test(entry.id) &&
      /^(?:Socketed Gems are Supported by Level # .+ Support|Grants Level # .+)$/i.test(entry.text)
    if ((!/^[a-z]+\.stat_\d+$/.test(entry.id) && !skillEffect) || /[\[\]{}]/.test(entry.text)) continue
    const rolls = entry.text.match(/#/g)?.length ?? 0
    if (rolls > 1 && (rolls !== 2 || !/# to #/.test(entry.text))) continue
    output.push([entry.id, entry.text])
  }
}
output.sort(([left, a], [right, b]) => left.localeCompare(right, 'en') || a.localeCompare(b, 'en'))
fs.writeFileSync(path.join(directory, 'screen-trade-stats.json'), JSON.stringify(output) + '\n')
console.log('Saved %d supplemental English trade stat descriptions.', output.length)
