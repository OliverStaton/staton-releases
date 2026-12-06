import type { PricingResult } from './pathofexile-trade'

interface Seller {
  accountName: string
  isMine: boolean
}

export function uniqueSellerPrices<T extends Seller> (offers: readonly T[], priceOf: (offer: T) => number | undefined) {
  const sellers = new Map<string, number>()
  for (const offer of offers) {
    const account = offer.accountName?.trim().toLowerCase()
    if (offer.isMine || !account) continue
    const price = priceOf(offer)
    if (price == null || !Number.isFinite(price) || price <= 0) continue
    if (price < (sellers.get(account) ?? Infinity)) sellers.set(account, price)
  }
  return [...sellers.values()].sort((a, b) => a - b)
}

export interface SellerPriceRange {
  currency: 'chaos' | 'divine'
  low: number
  high: number
  sellers: number
  approximate?: boolean
}

export function sellerPriceRange (
  prices: number[], currency: SellerPriceRange['currency'], approximate = false
): SellerPriceRange[] {
  if (!prices.length) return []
  const last = prices.length - 1
  return [{
    currency,
    approximate,
    sellers: prices.length,
    low: prices[prices.length >= 5 ? Math.floor(last / 4) : 0],
    high: prices[prices.length >= 5 ? Math.ceil(3 * last / 4) : last]
  }]
}

export function listingSellerPriceRanges (offers: readonly PricingResult[], divineRate?: number) {
  if (divineRate && Number.isFinite(divineRate) && divineRate > 0) {
    return sellerPriceRange(uniqueSellerPrices(offers, offer => offer.priceCurrency === 'chaos' ? offer.priceAmount
      : offer.priceCurrency === 'divine' ? offer.priceAmount * divineRate : undefined),
    'chaos', offers.some(offer => !offer.isMine && offer.priceCurrency === 'divine' && offer.priceAmount > 0))
  }
  return (['chaos', 'divine'] as const).flatMap(currency =>
    sellerPriceRange(uniqueSellerPrices(offers, offer => offer.priceCurrency === currency ? offer.priceAmount : undefined), currency))
}
