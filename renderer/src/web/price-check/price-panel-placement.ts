import type { ScreenItem } from '@ipc/types'

type Bounds = NonNullable<ScreenItem['tooltipBounds']>
type Side = 'stash' | 'inventory'
interface Placement { side: Side; inset: number; width: number }

export function pricePanelPlacement (
  viewport: Bounds, pointerX: number, preferredWidth: number, panelInset: number, tooltip?: Bounds
): Placement {
  const available = Math.max(0, viewport.width)
  const standard = Math.min(available, preferredWidth)
  const cursor = pointerX - viewport.x
  const preferredSide: Side = cursor > available / 2 ? 'inventory' : 'stash'
  const fallback = {
    side: preferredSide,
    width: standard,
    inset: Math.max(0, Math.min(panelInset, available - standard))
  }
  if (!tooltip || tooltip.width <= 0 || tooltip.height <= 0 ||
      tooltip.y >= viewport.y + viewport.height || tooltip.y + tooltip.height <= viewport.y ||
      tooltip.x >= viewport.x + available || tooltip.x + tooltip.width <= viewport.x) return fallback

  const gap = 12
  const left = Math.max(0, tooltip.x - viewport.x)
  const right = Math.min(available, tooltip.x + tooltip.width - viewport.x)
  const minimum = Math.ceil(standard * 0.75)
  const regions: Array<{ start: number; end: number; side: Side }> = [
    { start: 0, end: left - gap, side: 'stash' },
    { start: right + gap, end: available, side: 'inventory' }
  ]
  const clear = regions.flatMap(region =>
    cursor + gap <= region.start || cursor - gap >= region.end
      ? [region]
      : [{ ...region, end: cursor - gap }, { ...region, start: cursor + gap }])
    .filter(region => region.end - region.start >= minimum)
    .sort((a, b) => (b.end - b.start) - (a.end - a.start) ||
      Number(b.side === preferredSide) - Number(a.side === preferredSide))

  if (clear.length) {
    const { start, end, side } = clear[0]
    const width = Math.min(standard, Math.floor(end - start))
    const anchor = side === 'stash' ? fallback.inset : available - fallback.inset - width
    const x = Math.max(start, Math.min(anchor, end - width))
    return { side, width, inset: side === 'stash' ? x : available - x - width }
  }

  // When the tooltip fills the window, cover as little of it as possible.
  const overlap = (x: number) => Math.max(0, Math.min(x + minimum, right) - Math.max(x, left))
  const score = (x: number) => overlap(x) + (cursor >= x && cursor <= x + minimum ? available : 0)
  const leftScore = score(0)
  const rightScore = score(available - minimum)
  const side = leftScore === rightScore ? preferredSide : leftScore < rightScore ? 'stash' : 'inventory'
  return { side, width: minimum, inset: 0 }
}
