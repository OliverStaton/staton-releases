import type { FilterOrGroup, ItemFilters, StatFilter } from '../filters/interfaces'
import { createTradeRequest, requestResults, requestTradeResultList, type PricingResult } from './pathofexile-trade'
import { uniqueSellerPrices } from './seller-prices'

export function canCompareModifier (filter: StatFilter) {
  return !filter.screenUncertain && !filter.not &&
    filter.tradeId.length > 0 && filter.tradeId.every(id => !id.startsWith('item.'))
}

export function modifierComparisonPlan (filters: ItemFilters, stats: FilterOrGroup[], selected: StatFilter) {
  if (!canCompareModifier(selected) || !stats.includes(selected)) return
  const withFilter = createTradeRequest(filters, stats.map(stat => stat === selected ? { ...selected, disabled: false } : stat))
  const withoutFilter = createTradeRequest(filters, stats.map(stat => stat === selected ? { ...selected, disabled: true } : stat))
  if (JSON.stringify(withFilter) === JSON.stringify(withoutFilter)) return
  return { label: selected.text, roll: selected.roll?.value, league: filters.trade.league, withFilter, withoutFilter }
}

export type ModifierComparisonPlan = NonNullable<ReturnType<typeof modifierComparisonPlan>>

export function sampleMedian (listings: PricingResult[], divineRate: number | undefined) {
  const prices = uniqueSellerPrices(listings, listing => listing.priceCurrency === 'chaos' ? listing.priceAmount
    : listing.priceCurrency === 'divine' && divineRate ? listing.priceAmount * divineRate : undefined)
  const middle = Math.floor(prices.length / 2)
  const median = !prices.length ? undefined : prices.length % 2 ? prices[middle]
    : (prices[middle - 1] + prices[middle]) / 2
  return { count: prices.length, median }
}

export async function compareModifierListings (
  plan: ModifierComparisonPlan, accountName: string, divineRate: number | undefined, active: () => boolean
) {
  async function sample (request: ModifierComparisonPlan['withFilter']) {
    const result = await requestTradeResultList(request, plan.league, active)
    if (!active()) return
    const listings = result.result.length
      ? await requestResults(result.id, result.result.slice(0, 10), { accountName, active })
      : []
    return sampleMedian(listings, divineRate)
  }

  const withFilter = await sample(plan.withFilter)
  if (!withFilter || !active()) return
  const withoutFilter = await sample(plan.withoutFilter)
  if (withoutFilter && active()) return { withFilter, withoutFilter }
}
