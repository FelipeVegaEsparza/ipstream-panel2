import test from 'node:test'
import assert from 'node:assert/strict'

import { rotateAfterTrack, annotatedTrackUri } from '../lib/playlist-order.js'

const entries = [
  { trackId: 'a', title: 'A' },
  { trackId: 'b', title: 'B' },
  { trackId: 'c', title: 'C' },
]

test('rota la lista para arrancar por el tema siguiente', () => {
  const rotated = rotateAfterTrack(entries, 'b')
  assert.deepEqual(rotated.map((e) => e.trackId), ['c', 'a', 'b'])
})

test('si el último tema era el final, arranca por el primero', () => {
  const rotated = rotateAfterTrack(entries, 'c')
  assert.deepEqual(rotated.map((e) => e.trackId), ['a', 'b', 'c'])
})

test('si el tema ya no existe no se puede reanudar', () => {
  assert.equal(rotateAfterTrack(entries, 'zzz'), null)
})

test('una lista vacía o sin cursor no se reanuda', () => {
  assert.equal(rotateAfterTrack([], 'a'), null)
  assert.equal(rotateAfterTrack(entries, null), null)
})

test('no muta la lista original', () => {
  rotateAfterTrack(entries, 'a')
  assert.deepEqual(entries.map((e) => e.trackId), ['a', 'b', 'c'])
})

test('anota el tema con su playlist para on_track', () => {
  assert.equal(
    annotatedTrackUri('track-1', 'pl_123', '/var/lib/radio/c/mp3/x.mp3'),
    'annotate:track_id="track-1",playlist_id="pl_123":/var/lib/radio/c/mp3/x.mp3'
  )
})
