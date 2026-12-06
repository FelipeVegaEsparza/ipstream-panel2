let analyser: AnalyserNode | null = null
let context: AudioContext | null = null
let graphState: 'idle' | 'ready' | 'failed' = 'idle'

/** Reanuda el AudioContext si el sistema lo suspendió (cambio de app, etc.). */
export function resumeAudioGraph(): void {
  if (context && context.state === 'suspended') void context.resume()
}

/**
 * Crea una sola vez el grafo Web Audio para el elemento de audio compartido
 * (source -> analyser -> destination). No debe llamarse si el stream no es
 * CORS-capable, porque silenciaría la salida del elemento.
 *
 * Si la primera creación falla (p. ej. AudioContext no disponible todavía),
 * el siguiente intento vuelve a intentarlo en lugar de quedar roto para
 * siempre en la sesión.
 */
export function ensureAudioGraph(audio: HTMLAudioElement): AnalyserNode | null {
  if (graphState === 'ready') {
    resumeAudioGraph()
    return analyser
  }

  try {
    const Ctx =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext
    if (!Ctx) {
      graphState = 'failed'
      return null
    }

    const ctx = new Ctx()
    context = ctx
    const source = ctx.createMediaElementSource(audio)
    const node = ctx.createAnalyser()
    node.fftSize = 512
    node.smoothingTimeConstant = 0.85

    const gain = ctx.createGain()
    source.connect(node)
    node.connect(gain)
    gain.connect(ctx.destination)

    const resume = () => resumeAudioGraph()
    audio.addEventListener('play', resume)
    window.addEventListener('pointerdown', resume, { once: true })
    // iOS/Chrome suspenden el AudioContext al ocultar la pestaña; sin reanudar
    // el elemento sigue "reproduciendo" pero deja de sonar.
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') resumeAudioGraph()
    })
    ctx.addEventListener('statechange', () => {
      if (ctx.state === 'suspended' && !audio.paused) resumeAudioGraph()
    })

    analyser = node
    graphState = 'ready'
  } catch {
    analyser = null
    context = null
    graphState = 'failed'
  }
  return analyser
}
