// =====================================================
// lib/playlist-shuffle.ts
// Barajado aleatorio de los temas de una playlist intentando que no queden
// dos consecutivos del mismo artista. Los slots fijos (cápsulas u otro
// contenido) no se mueven: los temas se reordenan solo entre sus posiciones.
// =====================================================

export interface ShuffleResult<T> {
  /** Entradas en el nuevo orden (incluye los slots fijos en su posición). */
  items: T[]
  /** Pares de temas consecutivos del mismo artista que no se pudieron separar. */
  conflicts: number
  /** `true` si el orden de los temas cambió respecto al original. */
  changed: boolean
}

export interface ShuffleOptions<T> {
  artistOf: (entry: T) => string | null | undefined
  /** Entradas que no se mueven (cápsulas, etc.). */
  isFixed?: (entry: T) => boolean
  rng?: () => number
}

const MAX_ATTEMPTS = 24

function normalizeArtist(artist: string | null | undefined): string | null {
  const value = (artist || '').trim().toLowerCase()
  return value.length > 0 ? value : null
}

function shuffleArray<T>(items: T[], rng: () => number): T[] {
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

/**
 * Reparte los temas de un solo intento: elige al azar entre los artistas que
 * todavía tienen temas, con peso por cantidad restante y sin repetir el
 * artista recién colocado mientras haya otra opción.
 */
function interleaveOnce<T>(
  items: T[],
  artistOf: (entry: T) => string | null | undefined,
  rng: () => number
): T[] {
  const buckets = new Map<string | null, T[]>()
  for (const item of items) {
    const key = normalizeArtist(artistOf(item))
    const list = buckets.get(key)
    if (list) list.push(item)
    else buckets.set(key, [item])
  }

  const keys = Array.from(buckets.keys())
  const pools = new Map<string | null, T[]>()
  const remaining = new Map<string | null, number>()
  for (const key of keys) {
    pools.set(key, shuffleArray(buckets.get(key) as T[], rng))
    remaining.set(key, (buckets.get(key) as T[]).length)
  }

  const result: T[] = []
  let lastArtist: string | null = null
  let pending = items.length

  while (pending > 0) {
    let candidates = keys.filter(
      (key) => (remaining.get(key) as number) > 0 && key !== null && key !== lastArtist
    )
    if (candidates.length === 0) {
      candidates = keys.filter((key) => (remaining.get(key) as number) > 0)
    }

    const totalWeight = candidates.reduce(
      (sum, key) => sum + (remaining.get(key) as number),
      0
    )
    let pick = rng() * totalWeight
    let chosen = candidates[candidates.length - 1]
    for (const key of candidates) {
      pick -= remaining.get(key) as number
      if (pick <= 0) {
        chosen = key
        break
      }
    }

    const pool = pools.get(chosen) as T[]
    const item = pool.pop() as T
    remaining.set(chosen, (remaining.get(chosen) as number) - 1)
    result.push(item)
    lastArtist = chosen
    pending -= 1
  }

  return result
}

function mergeAtSlots<T>(entries: T[], order: T[], slotIndices: number[]): T[] {
  const out = entries.slice()
  slotIndices.forEach((slotIndex, orderIndex) => {
    out[slotIndex] = order[orderIndex]
  })
  return out
}

function countSongConflicts<T>(
  items: T[],
  slotSet: Set<number>,
  artistOf: (entry: T) => string | null | undefined
): number {
  let conflicts = 0
  for (let i = 1; i < items.length; i++) {
    if (!slotSet.has(i) || !slotSet.has(i - 1)) continue
    const prev = normalizeArtist(artistOf(items[i - 1]))
    const current = normalizeArtist(artistOf(items[i]))
    if (prev !== null && prev === current) conflicts += 1
  }
  return conflicts
}

/**
 * Baraja los temas de una playlist. Devuelve el mejor resultado de varios
 * intentos: primero prioriza evitar artistas consecutivos; entre empates,
 * prefiere un orden distinto al original.
 */
export function shufflePlaylistTracks<T>(
  entries: T[],
  options: ShuffleOptions<T>
): ShuffleResult<T> {
  const rng = options.rng ?? Math.random
  const isFixed = options.isFixed ?? (() => false)

  const slotIndices: number[] = []
  const movable: T[] = []
  entries.forEach((entry, index) => {
    if (!isFixed(entry)) {
      slotIndices.push(index)
      movable.push(entry)
    }
  })

  const slotSet = new Set(slotIndices)

  if (movable.length < 2) {
    return {
      items: entries.slice(),
      conflicts: countSongConflicts(entries, slotSet, options.artistOf),
      changed: false,
    }
  }

  const originalOrder = movable
  let bestItems = entries.slice()
  let bestConflicts = Number.POSITIVE_INFINITY
  let bestChanged = false

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const order = interleaveOnce(movable, options.artistOf, rng)
    const items = mergeAtSlots(entries, order, slotIndices)
    const conflicts = countSongConflicts(items, slotSet, options.artistOf)
    const changed = order.some((item, index) => item !== originalOrder[index])

    const better =
      conflicts < bestConflicts ||
      (conflicts === bestConflicts && changed && !bestChanged)
    if (better) {
      bestItems = items
      bestConflicts = conflicts
      bestChanged = changed
    }

    if (bestConflicts === 0 && bestChanged) break
  }

  return { items: bestItems, conflicts: bestConflicts, changed: bestChanged }
}
