import { act, render } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

class MockAudio {
  static instances: MockAudio[] = []
  static pauseCalls = 0
  static probeCapable = true

  src = ''
  preload = ''
  crossOrigin: string | null = null
  paused = true
  error: unknown = null
  ended = false
  readyState = 4
  currentTime = 0
  private listeners: Record<string, Array<() => void>> = {}

  constructor() {
    MockAudio.instances.push(this)
  }

  addEventListener(type: string, cb: () => void) {
    ;(this.listeners[type] ??= []).push(cb)
  }

  removeEventListener(type: string, cb: () => void) {
    this.listeners[type] = (this.listeners[type] ?? []).filter((f) => f !== cb)
  }

  private emit(type: string) {
    for (const cb of this.listeners[type] ?? []) cb()
  }

  /** Simula un evento del media element desde el test. */
  dispatch(type: string) {
    this.emit(type)
  }

  load() {
    queueMicrotask(() => this.emit(MockAudio.probeCapable ? 'loadedmetadata' : 'error'))
  }

  play() {
    this.paused = false
    this.emit('play')
    return Promise.resolve()
  }

  pause() {
    MockAudio.pauseCalls += 1
    this.paused = true
    this.emit('pause')
  }

  removeAttribute() {
    this.src = ''
  }
}

type PlayerModule = typeof import('./PlayerContext')
let mod: PlayerModule
let playerRef: ReturnType<PlayerModule['usePlayer']> | null = null

function Access() {
  playerRef = mod.usePlayer()
  return null
}

async function flush() {
  await act(async () => {
    await Promise.resolve()
  })
}

beforeEach(async () => {
  vi.resetModules()
  MockAudio.instances = []
  MockAudio.pauseCalls = 0
  MockAudio.probeCapable = true
  vi.stubGlobal('Audio', MockAudio)
  playerRef = null
  mod = await import('./PlayerContext')
})

describe('PlayerContext', () => {
  it('carga la nueva streamUrl cuando cambia en caliente', async () => {
    render(
      <mod.PlayerProvider>
        <Access />
      </mod.PlayerProvider>
    )
    const audio = MockAudio.instances[0]!

    act(() => playerRef!.setStreamUrl('https://x/A'))
    await flush()
    act(() => playerRef!.play())
    expect(audio.src).toBe('https://x/A')

    act(() => playerRef!.setStreamUrl('https://x/B'))
    await flush()
    expect(audio.src).toBe('https://x/B')
  })

  it('no reinicia la fuente si el sondeo CORS concluye en el mismo modo', async () => {
    MockAudio.probeCapable = false
    render(
      <mod.PlayerProvider>
        <Access />
      </mod.PlayerProvider>
    )

    act(() => playerRef!.setStreamUrl('https://x/A'))
    act(() => playerRef!.play())
    await flush()

    expect(MockAudio.pauseCalls).toBe(0)
  })

  it('reconecta la misma fuente cuando el elemento emite error', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      render(
        <mod.PlayerProvider>
          <Access />
        </mod.PlayerProvider>
      )
      const audio = MockAudio.instances[0]!

      act(() => playerRef!.setStreamUrl('https://x/A'))
      act(() => playerRef!.play())
      await flush()

      audio.error = { code: 2 }
      act(() => audio.dispatch('error'))

      await act(async () => {
        vi.advanceTimersByTime(1_000)
        await Promise.resolve()
      })

      // Se fuerza una conexión nueva (cache-buster) sobre la misma URL lógica.
      expect(audio.src.startsWith('https://x/A?_r=')).toBe(true)
      expect(audio.paused).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('play() vuelve a montar la fuente si quedó caída', async () => {
    render(
      <mod.PlayerProvider>
        <Access />
      </mod.PlayerProvider>
    )
    const audio = MockAudio.instances[0]!

    act(() => playerRef!.setStreamUrl('https://x/A'))
    act(() => playerRef!.play())
    await flush()
    expect(audio.src).toBe('https://x/A')

    audio.error = { code: 4 }
    act(() => playerRef!.play())

    expect(audio.src.startsWith('https://x/A?_r=')).toBe(true)
    expect(audio.paused).toBe(false)
  })
})
