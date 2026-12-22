const MAX_EDGE_DISTANCE = 110
const EDGE_RATIO = 0.2
const FAST_ZONE = 28
const SLOW_MIN_SPEED = 1.5
const SLOW_MAX_SPEED = 7
const FAST_MIN_SPEED = 8
const MAX_SPEED = 64

export function selectionAutoScrollSpeed(pointerY: number, top: number, bottom: number): number {
  const height = Math.max(0, bottom - top)
  const edge = Math.min(MAX_EDGE_DISTANCE, height * EDGE_RATIO)
  if (edge <= 0) return 0

  const direction = pointerY < top + edge ? -1 : pointerY > bottom - edge ? 1 : 0
  if (direction === 0) return 0

  const boundaryDistance = direction < 0 ? pointerY - top : bottom - pointerY
  if (boundaryDistance > FAST_ZONE) {
    const slowSpan = Math.max(1, edge - FAST_ZONE)
    const progress = Math.min(1, Math.max(0, (edge - boundaryDistance) / slowSpan))
    return direction * (SLOW_MIN_SPEED + progress * (SLOW_MAX_SPEED - SLOW_MIN_SPEED))
  }

  const fastProgress = Math.min(1, Math.max(0, (FAST_ZONE - boundaryDistance) / FAST_ZONE))
  return direction * (FAST_MIN_SPEED + fastProgress * (MAX_SPEED - FAST_MIN_SPEED))
}
