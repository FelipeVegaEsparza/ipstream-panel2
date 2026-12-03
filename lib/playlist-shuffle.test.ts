import { describe, expect, it } from 'vitest'
import { shufflePlaylistTracks } from './playlist-shuffle'

interface Entry {
  id: string
  artist: string | null
  capsuleId?: string | null
}

function makeEntries(artists: Array<string | null>): Entry[] {
  return artists.map((artist, index) => ({ id: `t${index + 1}`, artist }))
}

function adjacentSameArtistEntries(items: Entry[]): number {
  let count = 0
  for (let i = 1; i < items.length; i++) {
    const prev = (items[i - 1].artist || '').trim().toLowerCase()
    const current = (items[i].artist || '').trim().toLowerCase()
    if (prev && prev === current) count += 1
  }
  return count
}

describe('shufflePlaylistTracks', () => {
  it('evita artistas consecutivos cuando es posible y cambia el orden', () => {
    const entries = makeEntries([
      'A', 'A', 'A', 'A',
      'B', 'B', 'B',
      'C', 'C',
      'D',
    ])

    const result = shufflePlaylistTracks(entries, { artistOf: (entry) => entry.artist })

    expect(result.items).toHaveLength(entries.length)
    expect(result.conflicts).toBe(0)
    expect(result.changed).toBe(true)
    expect(adjacentSameArtistEntries(result.items)).toBe(0)
    // No se pierden ni duplican entradas.
    expect(new Set(result.items.map((entry) => entry.id))).toEqual(
      new Set(entries.map((entry) => entry.id))
    )
  })

  it('mantiene las cápsulas en su posición y solo baraja los temas', () => {
    const entries: Entry[] = [
      { id: 'song-1', artist: 'A' },
      { id: 'capsule-1', artist: 'A', capsuleId: 'cap_1' },
      { id: 'song-2', artist: 'A' },
      { id: 'song-3', artist: 'B' },
    ]

    const result = shufflePlaylistTracks(entries, {
      artistOf: (entry) => entry.artist,
      isFixed: (entry) => Boolean(entry.capsuleId),
    })

    expect(result.items[1]).toBe(entries[1])
    expect(result.conflicts).toBe(0)
    expect(result.changed).toBe(true)
    // Las canciones de la cápsula no se mueven de su slot.
    expect(result.items.filter((entry) => entry.capsuleId).map((entry) => entry.id)).toEqual([
      'capsule-1',
    ])
  })

  it('no considera los temas sin artista como el mismo artista', () => {
    const entries = makeEntries([null, null, null, '', 'A', 'B'])
    const result = shufflePlaylistTracks(entries, { artistOf: (entry) => entry.artist })
    expect(result.conflicts).toBe(0)
    expect(result.items).toHaveLength(entries.length)
  })

  it('hace el mejor esfuerzo cuando la separación es imposible', () => {
    const entries = makeEntries(['A', 'A', 'A', 'A', 'A', 'B'])
    const result = shufflePlaylistTracks(entries, { artistOf: (entry) => entry.artist })

    expect(result.items).toHaveLength(6)
    expect(result.changed).toBe(true)
    // 5 temas de A y solo 1 de B: mínimo posible = 3 pares juntos.
    expect(result.conflicts).toBe(3)
  })

  it('no cambia nada si hay menos de dos temas', () => {
    const entries = makeEntries(['A'])
    const result = shufflePlaylistTracks(entries, { artistOf: (entry) => entry.artist })
    expect(result.changed).toBe(false)
    expect(result.items).toEqual(entries)
  })
})
