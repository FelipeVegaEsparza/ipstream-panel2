#!/usr/bin/env node
// =====================================================
// CasterFly — retiro del modo aleatorio en vivo
// =====================================================
// Idempotente. Por defecto corre en dry-run; con --apply escribe.
//
//   node scripts/remove-playlist-shuffle.js
//   node scripts/remove-playlist-shuffle.js --apply
//
// Qué hace:
//   1. Detecta las playlists con shuffle=true.
//   2. Les baraja el orden real (playlist_entries) intentando no dejar dos
//      temas seguidos del mismo artista, manteniendo fijas las cápsulas.
//   3. Las deja con shuffle=false.
//
// Con --no-shuffle-order solo apaga el flag, sin reordenar.
//
// Ejecutar dentro del panel:
//   docker exec -it ipstream-app node scripts/remove-playlist-shuffle.js --apply

const { PrismaClient } = require('@prisma/client')

const MAX_ATTEMPTS = 24

function normalizeArtist(artist) {
  const value = (artist || '').trim().toLowerCase()
  return value.length > 0 ? value : null
}

function shuffleArray(items) {
  const out = items.slice()
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

function interleaveOnce(items, artistOf) {
  const buckets = new Map()
  for (const item of items) {
    const key = normalizeArtist(artistOf(item))
    const list = buckets.get(key)
    if (list) list.push(item)
    else buckets.set(key, [item])
  }

  const keys = Array.from(buckets.keys())
  const pools = new Map()
  const remaining = new Map()
  for (const key of keys) {
    pools.set(key, shuffleArray(buckets.get(key)))
    remaining.set(key, buckets.get(key).length)
  }

  const result = []
  let lastArtist = null
  let pending = items.length

  while (pending > 0) {
    let candidates = keys.filter(
      (key) => remaining.get(key) > 0 && key !== null && key !== lastArtist
    )
    if (candidates.length === 0) {
      candidates = keys.filter((key) => remaining.get(key) > 0)
    }

    const totalWeight = candidates.reduce((sum, key) => sum + remaining.get(key), 0)
    let pick = Math.random() * totalWeight
    let chosen = candidates[candidates.length - 1]
    for (const key of candidates) {
      pick -= remaining.get(key)
      if (pick <= 0) {
        chosen = key
        break
      }
    }

    const pool = pools.get(chosen)
    const item = pool.pop()
    remaining.set(chosen, remaining.get(chosen) - 1)
    result.push(item)
    lastArtist = chosen
    pending -= 1
  }

  return result
}

function mergeAtSlots(entries, order, slotIndices) {
  const out = entries.slice()
  slotIndices.forEach((slotIndex, orderIndex) => {
    out[slotIndex] = order[orderIndex]
  })
  return out
}

function countSongConflicts(items, slotSet, artistOf) {
  let conflicts = 0
  for (let i = 1; i < items.length; i++) {
    if (!slotSet.has(i) || !slotSet.has(i - 1)) continue
    const prev = normalizeArtist(artistOf(items[i - 1]))
    const current = normalizeArtist(artistOf(items[i]))
    if (prev !== null && prev === current) conflicts += 1
  }
  return conflicts
}

function shuffleEntries(entries, artistOf, isFixed) {
  const slotIndices = []
  const movable = []
  entries.forEach((entry, index) => {
    if (!isFixed(entry)) {
      slotIndices.push(index)
      movable.push(entry)
    }
  })

  const slotSet = new Set(slotIndices)
  const originalOrder = movable
  let bestItems = entries.slice()
  let bestConflicts = Number.POSITIVE_INFINITY
  let bestChanged = false

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const order = interleaveOnce(movable, artistOf)
    const items = mergeAtSlots(entries, order, slotIndices)
    const conflicts = countSongConflicts(items, slotSet, artistOf)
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

function chunk(items, size) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

async function main() {
  const apply = process.argv.includes('--apply')
  const shuffleOrder = !process.argv.includes('--no-shuffle-order')
  const prisma = new PrismaClient()

  try {
    const playlists = await prisma.playlist.findMany({
      where: { shuffle: true },
      include: {
        client: { select: { name: true } },
        entries: {
          orderBy: { order: 'asc' },
          include: { track: { select: { id: true, artist: true, capsuleId: true } } },
        },
      },
    })

    if (playlists.length === 0) {
      console.log('No hay playlists con shuffle activo. Nada que hacer.')
      return
    }

    for (const playlist of playlists) {
      const label = `${playlist.client?.name || playlist.clientId} / ${playlist.name} (${playlist.entries.length} temas)`
      if (shuffleOrder && playlist.entries.length > 1) {
        const result = shuffleEntries(
          playlist.entries,
          (entry) => entry.track?.artist,
          (entry) => Boolean(entry.track?.capsuleId)
        )
        const conflictsMsg =
          result.conflicts > 0
            ? `, ${result.conflicts} par(es) del mismo artista sin separar`
            : ''
        console.log(
          `${apply ? 'aplicar' : 'dry-run'}: ${label} → reordenar${conflictsMsg}, shuffle=false`
        )
        if (apply && result.changed) {
          const updates = result.items.map((entry, index) => ({
            id: entry.id,
            order: index + 1,
          }))
          for (const group of chunk(updates, 500)) {
            await prisma.$transaction(
              group.map((update) =>
                prisma.playlistEntry.update({
                  where: { id: update.id },
                  data: { order: update.order },
                })
              ),
              { timeout: 60000 }
            )
          }
        }
      } else {
        console.log(`${apply ? 'aplicar' : 'dry-run'}: ${label} → shuffle=false`)
      }

      if (apply) {
        await prisma.playlist.update({
          where: { id: playlist.id },
          data: { shuffle: false },
        })
      }
    }

    if (apply) {
      console.log(`Listo: ${playlists.length} playlist(s) actualizadas.`)
    } else {
      console.log('Dry-run. Volvé a ejecutar con --apply para escribir.')
    }
  } finally {
    await prisma.$disconnect()
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
