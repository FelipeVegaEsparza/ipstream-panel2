import {
  createContext,
  use,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode
} from 'react'

export interface PlayerContextValue {
  audio: HTMLAudioElement
  streamUrl: string | null
  isPlaying: boolean
  corsCapable: boolean
  setStreamUrl: (url: string) => void
  play: () => void
  pause: () => void
  toggle: () => void
}

const audioElement = new Audio()
audioElement.preload = 'none'

/** Backoff de reconexión (ms) cuando la señal se corta. */
const RECONNECT_STEPS = [800, 1500, 3000, 6000, 12_000]
/** Cada cuánto se vigila que la señal siga avanzando. */
const WATCHDOG_INTERVAL_MS = 5_000
/** Ticks consecutivos sin avanzar (≈10 s) antes de reconectar. */
const STALL_TICKS = 2

/** Añade un parámetro único para forzar una conexión nueva al mismo stream. */
function withCacheBuster(url: string): string {
  const separator = url.includes('?') ? '&' : '?'
  return `${url}${separator}_r=${Date.now()}`
}

/**
 * iOS y Android suspenden o cierran la conexión del stream al bloquear la
 * pantalla, cambiar de app o de red (Wi-Fi ↔ datos). En móvil reproducimos
 * directo, sin sondeo CORS ni Web Audio: el medidor VU rutea el <audio> por
 * `createMediaElementSource`, y en iOS eso silencia la señal cuando el sistema
 * suspende el AudioContext (pantalla bloqueada, llamada, segundo plano).
 */
function isMobileClient(): boolean {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  if (/Android|iPhone|iPad|iPod|Mobile|IEMobile|Opera Mini/i.test(ua)) return true
  // iPadOS se reporta como Macintosh.
  return /Macintosh/.test(ua) && (navigator.maxTouchPoints ?? 0) > 1
}

/**
 * Comprueba si una URL de stream responde con cabeceras CORS usando un
 * elemento temporal, SIN tocar el elemento de audio compartido (así nunca se
 * interrumpe una reproducción en curso ni se descarga la señal en segundo
 * plano sin que el usuario pulse play).
 */
function probeStreamCors(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = new Audio()
    probe.preload = 'auto'
    probe.crossOrigin = 'anonymous'

    let settled = false
    const cleanup = () => {
      probe.removeEventListener('error', onError)
      probe.removeEventListener('canplay', onCanPlay)
      probe.removeEventListener('loadedmetadata', onLoadedMetadata)
      clearTimeout(timer)
    }
    const finish = (capable: boolean) => {
      if (settled) return
      settled = true
      cleanup()
      try {
        probe.removeAttribute('src')
        probe.load()
      } catch {
        // noop
      }
      resolve(capable)
    }
    const onError = () => finish(false)
    const onCanPlay = () => finish(true)
    const onLoadedMetadata = () => finish(true)

    const timer = setTimeout(() => finish(false), 8_000)

    probe.addEventListener('error', onError, { once: true })
    probe.addEventListener('canplay', onCanPlay, { once: true })
    probe.addEventListener('loadedmetadata', onLoadedMetadata, { once: true })
    probe.src = url
    probe.load()
  })
}

const PlayerContext = createContext<PlayerContextValue | null>(null)

interface PlayerProviderProps {
  children: ReactNode
}

export function PlayerProvider({ children }: PlayerProviderProps) {
  const [streamUrl, setStreamUrlState] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [corsCapable, setCorsCapable] = useState(false)

  const requestedUrlRef = useRef<string | null>(null)
  const loadedUrlRef = useRef<string | null>(null)
  const corsRef = useRef<boolean | null>(null)
  const appliedCorsRef = useRef<boolean | null>(null)
  const isPlayingRef = useRef(false)
  const probeSeqRef = useRef(0)

  /** El usuario pidió reproducir; sobrevive a cortes/interrupciones. */
  const wantPlayRef = useRef(false)
  const reconnectAttemptRef = useRef(0)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** Última posición conocida, para detectar una señal congelada. */
  const lastTimeRef = useRef(0)
  const stallTicksRef = useRef(0)

  const applySource = useCallback(
    (url: string, cors: boolean, forceReload = false) => {
      audioElement.crossOrigin = cors ? 'anonymous' : null
      audioElement.src = forceReload ? withCacheBuster(url) : url
      loadedUrlRef.current = url
      appliedCorsRef.current = cors
    },
    []
  )

  const clearReconnect = useCallback(() => {
    if (reconnectTimerRef.current != null) {
      clearTimeout(reconnectTimerRef.current)
      reconnectTimerRef.current = null
    }
  }, [])

  /**
   * Reconexión: vuelve a montar la misma fuente (con cache-buster) y reintenta
   * play(). `immediate` salta el backoff (al recuperar red o primer plano).
   */
  const reconnect = useCallback(
    (immediate = false) => {
      const url = requestedUrlRef.current
      if (!url || !wantPlayRef.current) return
      if (reconnectTimerRef.current != null) return

      const attempt = immediate ? 0 : reconnectAttemptRef.current
      const delay = immediate
        ? 0
        : RECONNECT_STEPS[Math.min(attempt, RECONNECT_STEPS.length - 1)]
      reconnectAttemptRef.current = attempt + 1

      reconnectTimerRef.current = setTimeout(() => {
        reconnectTimerRef.current = null
        const target = requestedUrlRef.current
        if (!target || !wantPlayRef.current) return
        try {
          audioElement.pause()
        } catch {
          // noop
        }
        applySource(target, corsRef.current === true, true)
        void audioElement.play().catch(() => setIsPlaying(false))
      }, delay)
    },
    [applySource]
  )

  useEffect(() => {
    const onPlay = () => {
      isPlayingRef.current = true
      setIsPlaying(true)
    }
    const onPlaying = () => {
      isPlayingRef.current = true
      setIsPlaying(true)
      reconnectAttemptRef.current = 0
      stallTicksRef.current = 0
      lastTimeRef.current = audioElement.currentTime
      clearReconnect()
    }
    const onPause = () => {
      isPlayingRef.current = false
      setIsPlaying(false)
    }
    // La conexión murió (timeout de Icecast, cambio de red, suspensión del
    // sistema): reintentar en lugar de quedar mudo hasta recargar la app.
    const onError = () => {
      setIsPlaying(false)
      reconnect()
    }
    const onEnded = () => reconnect()

    audioElement.addEventListener('play', onPlay)
    audioElement.addEventListener('playing', onPlaying)
    audioElement.addEventListener('pause', onPause)
    audioElement.addEventListener('error', onError)
    audioElement.addEventListener('ended', onEnded)
    return () => {
      audioElement.removeEventListener('play', onPlay)
      audioElement.removeEventListener('playing', onPlaying)
      audioElement.removeEventListener('pause', onPause)
      audioElement.removeEventListener('error', onError)
      audioElement.removeEventListener('ended', onEnded)
    }
  }, [reconnect, clearReconnect])

  // Vigila que la señal realmente avance. Si el elemento sigue "reproduciendo"
  // pero el tiempo se congela, la conexión está muerta y hay que reconectar.
  useEffect(() => {
    const id = setInterval(() => {
      if (!wantPlayRef.current) return
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') {
        return
      }
      if (audioElement.paused) {
        reconnect()
        return
      }
      const time = audioElement.currentTime
      if (time === lastTimeRef.current && audioElement.readyState < 3) {
        stallTicksRef.current += 1
      } else {
        stallTicksRef.current = 0
        lastTimeRef.current = time
      }
      if (stallTicksRef.current >= STALL_TICKS) {
        stallTicksRef.current = 0
        reconnect()
      }
    }, WATCHDOG_INTERVAL_MS)
    return () => clearInterval(id)
  }, [reconnect])

  // Al volver a primer plano o recuperar la red, reanudar/reconectar.
  useEffect(() => {
    const onVisibility = () => {
      if (typeof document === 'undefined') return
      if (document.visibilityState !== 'visible' || !wantPlayRef.current) return
      reconnectAttemptRef.current = 0
      if (audioElement.paused) {
        // Intento directo (iOS permite reanudar audio ya iniciado por el
        // usuario); si falla, reconexión completa.
        void audioElement.play().catch(() => reconnect(true))
      } else if (audioElement.error || audioElement.readyState === 0) {
        reconnect(true)
      } else {
        lastTimeRef.current = audioElement.currentTime
        stallTicksRef.current = 0
      }
    }
    const onOnline = () => {
      if (!wantPlayRef.current) return
      reconnectAttemptRef.current = 0
      reconnect(true)
    }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('online', onOnline)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('online', onOnline)
    }
  }, [reconnect])

  const setStreamUrl = useCallback(
    (url: string) => {
      // Mismo destino solicitado: no reprobar ni reiniciar nada.
      if (requestedUrlRef.current === url) return
      requestedUrlRef.current = url
      setStreamUrlState(url)
      setCorsCapable(false)

      const mobile = isMobileClient()
      corsRef.current = mobile ? false : null
      appliedCorsRef.current = null

      // Con intención de reproducir, cargar de inmediato: en móvil no se puede
      // esperar un sondeo que la red inestable puede no completar.
      if (wantPlayRef.current) {
        applySource(url, false)
        void audioElement.play().catch(() => setIsPlaying(false))
      }

      // En móvil no sondeamos CORS: evita una segunda conexión al stream y el
      // Web Audio del VU, que rompe el audio en segundo plano en iOS.
      if (mobile) return

      const token = ++probeSeqRef.current
      void probeStreamCors(url).then((capable) => {
        if (token !== probeSeqRef.current) return
        corsRef.current = capable
        setCorsCapable(capable)
        if (!isPlayingRef.current) return
        if (loadedUrlRef.current !== url) {
          // La URL cambió en caliente mientras sonaba: cargar la nueva fuente y
          // continuar (no basta con re-aplicar CORS sobre la fuente anterior).
          applySource(url, capable)
          void audioElement.play().catch(() => setIsPlaying(false))
        } else if (appliedCorsRef.current !== capable) {
          // La misma URL, pero el modo CORS aprendido cambió: re-aplicar para
          // habilitar el medidor VU.
          audioElement.pause()
          applySource(url, capable)
          void audioElement.play().catch(() => setIsPlaying(false))
        }
      })
    },
    [applySource]
  )

  const play = useCallback(() => {
    const url = requestedUrlRef.current
    if (!url) return
    wantPlayRef.current = true
    reconnectAttemptRef.current = 0

    // Si la fuente murió (error/cortada), recargarla: play() sobre un elemento
    // con la conexión caída se rechaza y obligaba a recargar la app.
    const broken = Boolean(audioElement.error) || audioElement.ended
    if (broken || loadedUrlRef.current !== url) {
      applySource(url, corsRef.current === true, broken && loadedUrlRef.current === url)
    }
    void audioElement.play().catch(() => setIsPlaying(false))
  }, [applySource])

  const pause = useCallback(() => {
    wantPlayRef.current = false
    clearReconnect()
    audioElement.pause()
  }, [clearReconnect])

  const toggle = useCallback(() => {
    if (audioElement.paused) {
      play()
    } else {
      pause()
    }
  }, [play, pause])

  return (
    <PlayerContext
      value={{
        audio: audioElement,
        streamUrl,
        isPlaying,
        corsCapable,
        setStreamUrl,
        play,
        pause,
        toggle
      }}
    >
      {children}
    </PlayerContext>
  )
}

export function usePlayer(): PlayerContextValue {
  const ctx = use(PlayerContext)
  if (!ctx) {
    throw new Error('usePlayer must be used within a PlayerProvider')
  }
  return ctx
}
