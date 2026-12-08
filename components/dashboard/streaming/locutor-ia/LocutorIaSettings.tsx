'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { showToast } from '@/components/ui/toast'
import { SparklesIcon, PlusIcon, Trash2Icon, PlayIcon, SaveIcon } from 'lucide-react'
import { DEFAULT_PRESENTER_PHRASES } from '@/lib/live-console/presenter'
import { TTS_QUALITY_PRESETS } from '@/lib/tts-quality'
import { AiCreditsCard } from '@/components/dashboard/AiCreditsCard'
import { EffectPreviewButton } from '@/components/sound-effects/EffectPreviewButton'
import { useDashboardI18n } from '@/components/providers/DashboardI18nProvider'
import {
  AutoDjProgressModal,
  EMPTY_APPLY_STATE,
  type AutoDjApplyStage,
  type AutoDjApplyState,
} from './AutoDjProgressModal'

interface Config {
  enabled: boolean
  every: number
  phrases: string[]
  voiceId: string
  voiceStyle: number
  voicePreset?: string
  globalVoicePreset?: string
  effectiveVoicePreset?: string
  voices: { id: string; name: string; description?: string; gender?: 'male' | 'female' }[]
  provider?: 'elevenlabs' | 'fish'
  timeEveryMinutes: number
  weatherEveryMinutes: number
  aiEnabled: boolean
  remaining: number
  limit: number
  used: number
  period: string
  stationName: string
}

const input =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground focus:border-brand focus:outline-none'

const INTERVALS = [0, 15, 30, 60, 120, 180, 240]

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof DOMException && err.name === 'TimeoutError') return fallback
  return err instanceof Error && err.message ? err.message : fallback
}

function VoiceRow({
  voice,
  selected,
  onSelect,
}: {
  voice: { id: string; name: string; description?: string }
  selected: boolean
  onSelect: () => void
}) {
  return (
    <div className="flex items-center gap-3 rounded-lg border border-border bg-background px-3 py-2">
      <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
        <input
          type="radio"
          name="ai-voice"
          checked={selected}
          onChange={onSelect}
          className="h-4 w-4 accent-[var(--brand-500)]"
        />
        <span className="min-w-0">
          <span className="block truncate text-sm text-foreground">{voice.name}</span>
          {voice.description && (
            <span className="block text-[11px] text-muted-foreground">{voice.description}</span>
          )}
        </span>
      </label>
      <EffectPreviewButton
        src={`/api/dashboard/streaming/ai/voice-preview${voice.id ? `?voiceId=${encodeURIComponent(voice.id)}` : ''}`}
        name={voice.name}
      />
    </div>
  )
}


export function LocutorIaSettings() {
  const { t } = useDashboardI18n()
  const [config, setConfig] = useState<Config | null>(null)
  const [enabled, setEnabled] = useState(false)
  const [every, setEvery] = useState(3)
  const [phrases, setPhrases] = useState<string[]>([...DEFAULT_PRESENTER_PHRASES])
  const [voiceId, setVoiceId] = useState('')
  const [voiceStyle, setVoiceStyle] = useState(0)
  const [voicePreset, setVoicePreset] = useState('')
  const [timeEveryMinutes, setTimeEveryMinutes] = useState(0)
  const [weatherEveryMinutes, setWeatherEveryMinutes] = useState(0)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [applying, setApplying] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [applyMessage, setApplyMessage] = useState<string | null>(null)
  const [applyState, setApplyState] = useState<AutoDjApplyState>(EMPTY_APPLY_STATE)
  // Evita que la restauración del modal pise una aplicación recién lanzada.
  const applyStartedRef = useRef(false)

  const load = async () => {
    try {
      const res = await fetch('/api/dashboard/streaming/ai/config', { cache: 'no-store' })
      const data = await res.json()
      if (!res.ok) throw new Error(data?.message || data?.error || t('streaming.locutor.loadError'))
      setConfig(data)
      setEnabled(Boolean(data.enabled))
      setEvery(Number(data.every) || 3)
      setPhrases(Array.isArray(data.phrases) && data.phrases.length ? data.phrases : [...DEFAULT_PRESENTER_PHRASES])
      setVoiceId(data.voiceId || '')
      setVoiceStyle(Number(data.voiceStyle) || 0)
      setVoicePreset(data.voicePreset || '')
      setTimeEveryMinutes(Number(data.timeEveryMinutes) || 0)
      setWeatherEveryMinutes(Number(data.weatherEveryMinutes) || 0)
    } catch (err) {
      setError(err instanceof Error ? err.message : t('streaming.locutor.loadError'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  const save = async (options: { silent?: boolean; enabled?: boolean } = {}): Promise<boolean> => {
    const enabledValue = options.enabled ?? enabled
    setSaving(true)
    setError(null)
    try {
      const clean = phrases.map((phrase) => phrase.trim()).filter(Boolean)
      const res = await fetch('/api/dashboard/streaming/ai/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(20_000),
        body: JSON.stringify({
          enabled: enabledValue,
          every,
          phrases: clean.length ? clean : DEFAULT_PRESENTER_PHRASES,
          voiceId,
          voiceStyle,
          voicePreset,
          timeEveryMinutes,
          weatherEveryMinutes,
        }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data?.message || data?.error || t('streaming.locutor.saveError'))
      setConfig(data)
      setEnabled(Boolean(data.enabled))
      setPhrases(Array.isArray(data.phrases) && data.phrases.length ? data.phrases : clean)
      if (!options.silent) {
        showToast({ type: 'success', title: t('streaming.locutor.saveSuccess') })
      }
      return true
    } catch (err) {
      setError(errorMessage(err, t('streaming.locutor.saveError')))
      return false
    } finally {
      setSaving(false)
    }
  }

  const closeApplyModal = () => {
    if (applyState.phase === 'saving' || applyState.phase === 'running') return
    setApplyState(EMPTY_APPLY_STATE)
  }

  const applyAutoDj = async (options: { allowLarge?: boolean } = {}) => {
    // Aplicar al AutoDJ implica activar el presentador: el backend también lo
    // deja activo al terminar. Si estaba apagado, lo activamos y guardamos con
    // `enabled=true` para que el estado quede consistente.
    const enableNow = !enabled
    if (enableNow) setEnabled(true)
    setApplying(true)
    setError(null)
    setApplyMessage(null)
    applyStartedRef.current = true
    setApplyState({ ...EMPTY_APPLY_STATE, open: true, phase: 'saving' })

    const saved = await save({
      silent: true,
      ...(enableNow ? { enabled: true } : {}),
    })
    if (!saved) {
      if (enableNow) setEnabled(false)
      setApplyState((prev) => ({
        ...prev,
        phase: 'error',
        failedAt: 'save',
        message: t('streaming.locutor.saveError'),
      }))
      setApplying(false)
      return
    }

    setApplyState((prev) => ({ ...prev, phase: 'running', stage: 'preparing' }))

    try {
      const res = await fetch('/api/dashboard/streaming/ai/autodj', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          every,
          ...(options.allowLarge ? { allowLarge: true } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const error = new Error(
          data?.message || data?.error || t('streaming.locutor.autodjError')
        ) as Error & { code?: string }
        error.code = typeof data?.error === 'string' ? data.error : undefined
        throw error
      }
      const job = data?.job
      if (!job?.id) throw new Error(t('streaming.locutor.autodjError'))

      const phase: AutoDjApplyState['phase'] =
        job.status === 'done' ? 'done' : job.status === 'error' ? 'error' : 'running'
      const stage: AutoDjApplyStage =
        job.stage === 'generating' || job.stage === 'promoting' || job.stage === 'done'
          ? job.stage
          : 'preparing'

      setApplyState({
        open: true,
        phase,
        jobId: job.id,
        playlistName: job.playlistName ?? null,
        total: Number(job.total) || 0,
        completed: Number(job.completed) || 0,
        stage,
        generated: Number(job.generated) || 0,
        message: job.error ?? null,
        errorCode: null,
        failedAt: phase === 'error' ? 'job' : null,
        notice: null,
      })
      if (phase === 'error') {
        setApplying(false)
      } else if (phase === 'done') {
        setApplyMessage(job.message || t('streaming.locutor.autodjUpdated'))
        showToast({ type: 'success', title: t('streaming.locutor.autodjUpdated') })
        setApplying(false)
        void load()
      }
    } catch (err) {
      const message = errorMessage(err, t('streaming.locutor.autodjError'))
      const code = (err as { code?: string } | null)?.code ?? null
      if (code === 'large_playlist_confirmation_required') {
        // La playlist supera el recomendado (80 intros): mostramos la
        // confirmación en el modal para reintentar con allowLarge.
        setApplying(false)
        setApplyState({
          ...EMPTY_APPLY_STATE,
          open: true,
          phase: 'confirm',
          message,
          errorCode: code,
        })
        return
      }
      setError(message)
      setApplyState((prev) => ({
        ...prev,
        phase: 'error',
        failedAt: 'job',
        message,
        errorCode: code,
      }))
      setApplying(false)
    }
  }

  // Polling del trabajo de generación (corre en segundo plano en el servidor).
  useEffect(() => {
    if (!applyState.open || applyState.phase !== 'running' || !applyState.jobId) return
    const jobId = applyState.jobId
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | null = null
    let misses = 0

    const tick = async () => {
      try {
        const res = await fetch(
          `/api/dashboard/streaming/ai/autodj?jobId=${encodeURIComponent(jobId)}`,
          { cache: 'no-store' }
        )
        const data = await res.json().catch(() => ({}))
        if (!res.ok) {
          if (res.status >= 400 && res.status < 500) {
            if (cancelled) return
            const message = data?.message || data?.error || t('streaming.locutor.autodjError')
            setError(message)
            setApplyState((prev) => ({
              ...prev,
              phase: 'error',
              failedAt: 'job',
              notice: null,
              message,
            }))
            setApplying(false)
            return
          }
          throw new Error('poll_failed')
        }
        misses = 0
        if (cancelled) return

        const job = data?.job
        if (!job) {
          const message = t('streaming.locutor.progressLost')
          setError(message)
          setApplyState((prev) => ({
            ...prev,
            phase: 'error',
            failedAt: 'job',
            notice: null,
            message,
          }))
          setApplying(false)
          return
        }

        const stage: AutoDjApplyStage =
          job.stage === 'generating' || job.stage === 'promoting' || job.stage === 'done'
            ? job.stage
            : 'preparing'

        if (job.status === 'done') {
          setApplyState((prev) => ({
            ...prev,
            phase: 'done',
            stage: 'done',
            total: Number(job.total) || prev.total,
            completed: Number(job.completed) || prev.completed,
            generated: Number(job.generated) || 0,
            message: job.message ?? null,
            notice: null,
          }))
          setApplyMessage(job.message || t('streaming.locutor.autodjUpdated'))
          showToast({ type: 'success', title: t('streaming.locutor.autodjUpdated') })
          setApplying(false)
          void load()
          return
        }

        if (job.status === 'error') {
          const message = job.error || t('streaming.locutor.autodjError')
          setError(message)
          setApplyState((prev) => ({
            ...prev,
            phase: 'error',
            failedAt: 'job',
            stage,
            notice: null,
            message,
          }))
          setApplying(false)
          return
        }

        setApplyState((prev) => ({
          ...prev,
          stage,
          total: Number(job.total) || prev.total,
          completed: Number(job.completed) || 0,
          generated: Number(job.generated) || 0,
          notice: null,
        }))
        timer = setTimeout(() => void tick(), 1500)
      } catch {
        if (cancelled) return
        misses += 1
        setApplyState((prev) => ({ ...prev, notice: 'network' }))
        // La generación sigue en el servidor: reintentamos sin cortar el modal.
        timer = setTimeout(() => void tick(), misses > 5 ? 5000 : 2000)
      }
    }

    timer = setTimeout(() => void tick(), 700)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [applyState.open, applyState.phase, applyState.jobId, t])

  // Restaura el modal si se recargó la página mientras la generación seguía.
  useEffect(() => {
    let cancelled = false
    const restore = async () => {
      try {
        const res = await fetch('/api/dashboard/streaming/ai/autodj', { cache: 'no-store' })
        if (!res.ok) return
        const data = await res.json().catch(() => ({}))
        const job = data?.job
        if (cancelled || applyStartedRef.current) return
        if (!job?.id || job.status !== 'running') return
        setApplying(true)
        setApplyState({
          open: true,
          phase: 'running',
          jobId: job.id,
          playlistName: job.playlistName ?? null,
          total: Number(job.total) || 0,
          completed: Number(job.completed) || 0,
          stage:
            job.stage === 'generating' || job.stage === 'promoting' ? job.stage : 'preparing',
          generated: Number(job.generated) || 0,
          message: null,
          errorCode: null,
          failedAt: null,
          notice: null,
        })
      } catch {
        // Sin trabajo en curso (o sin conexión): no mostramos nada.
      }
    }
    void restore()
    return () => {
      cancelled = true
    }
  }, [])

  // Aviso del navegador si intentan cerrar/recargar con la generación en curso.
  useEffect(() => {
    if (!applyState.open || (applyState.phase !== 'saving' && applyState.phase !== 'running')) {
      return
    }
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }
    window.addEventListener('beforeunload', handler)
    return () => window.removeEventListener('beforeunload', handler)
  }, [applyState.open, applyState.phase])

  const voiceOptions = config?.voices ?? []
  const femaleVoices = voiceOptions.filter((voice) => voice.gender === 'female')
  const maleVoices = voiceOptions.filter((voice) => voice.gender === 'male')
  const unclassifiedVoices = voiceOptions.filter((voice) => !voice.gender)

  const updatePhrase = (index: number, value: string) => {
    setPhrases((prev) => prev.map((phrase, i) => (i === index ? value.slice(0, 240) : phrase)))
  }

  const addPhrase = () => {
    if (phrases.length >= 20) return
    setPhrases((prev) => [...prev, t('streaming.locutor.defaultPhrase')])
  }

  const removePhrase = (index: number) => {
    setPhrases((prev) => prev.filter((_, i) => i !== index))
  }

  if (loading) {
    return <div className="card text-sm text-muted-foreground">{t('streaming.locutor.loading')}</div>
  }

  if (!config) {
    return <div className="card text-sm text-red-300">{error || t('streaming.locutor.loadErrorShort')}</div>
  }

  if (!config.aiEnabled) {
    return (
      <div className="card max-w-2xl space-y-3">
        <h2 className="flex items-center gap-2 text-xl font-semibold text-foreground">
          <SparklesIcon className="h-5 w-5 text-brand" />
          {t('streaming.locutor.requirePlanTitle')}
        </h2>
        <p className="text-sm text-muted-foreground">
          {t('streaming.locutor.requirePlanText')}
        </p>
        <Link href="/dashboard/streaming/live" className="text-sm text-brand hover:underline">
          {t('streaming.locutor.goLive')}
        </Link>
      </div>
    )
  }

  return (
    <div className="max-w-4xl space-y-5">
      <AiCreditsCard
        limit={config.limit}
        used={config.used}
        remaining={config.remaining}
        period={config.period}
      />

   <div className="rounded-panel border border-brand/30 bg-brand/5 p-4">
        <p className="text-sm font-semibold text-foreground">{t('streaming.locutor.howItWorks')}</p>
        <div className="mt-2 grid gap-2 text-xs text-muted-foreground sm:grid-cols-3">
          <p><strong className="text-foreground">1.</strong> {t('streaming.locutor.step1')}</p>
          <p><strong className="text-foreground">2.</strong> {t('streaming.locutor.step2')}</p>
          <p><strong className="text-foreground">3.</strong> {t('streaming.locutor.step3')}</p>
        </div>
      </div>

      <section className="card space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{t('streaming.locutor.voiceSection')}</h2>
          <p className="text-sm text-muted-foreground">
            {config.provider === 'fish'
              ? t('streaming.locutor.fishConfigured')
              : t('streaming.locutor.voiceUsage')}
          </p>
        </div>
        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{t('streaming.locutor.voice')}</label>
            <div className="space-y-2">
              <VoiceRow
                voice={{ id: '', name: t('streaming.locutor.defaultVoice') }}
                selected={voiceId === ''}
                onSelect={() => setVoiceId('')}
              />
              {femaleVoices.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-muted-foreground">{t('streaming.locutor.femaleVoices')}</p>
                  {femaleVoices.map((voice) => (
                    <VoiceRow
                      key={voice.id}
                      voice={voice}
                      selected={voiceId === voice.id}
                      onSelect={() => setVoiceId(voice.id)}
                    />
                  ))}
                </div>
              )}
              {maleVoices.length > 0 && (
                <div className="space-y-1.5">
                  <p className="text-[11px] font-medium text-muted-foreground">{t('streaming.locutor.maleVoices')}</p>
                  {maleVoices.map((voice) => (
                    <VoiceRow
                      key={voice.id}
                      voice={voice}
                      selected={voiceId === voice.id}
                      onSelect={() => setVoiceId(voice.id)}
                    />
                  ))}
                </div>
              )}
              {unclassifiedVoices.length > 0 && (
                <div className="space-y-1.5">
                  {unclassifiedVoices.map((voice) => (
                    <VoiceRow
                      key={voice.id}
                      voice={voice}
                      selected={voiceId === voice.id}
                      onSelect={() => setVoiceId(voice.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>

          {config.provider === 'elevenlabs' && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('streaming.locutor.expressivity', { value: voiceStyle })}
                </label>
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={5}
                  value={voiceStyle}
                  onChange={(e) => setVoiceStyle(Number(e.target.value))}
                  className="mt-3 w-full accent-[var(--brand-500)]"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-muted-foreground">
                  {t('streaming.locutor.qualityPreset')}
                </label>
                <select value={voicePreset} onChange={(e) => setVoicePreset(e.target.value)} className={input}>
                  <option value="">
                    {t('streaming.locutor.qualityInherit')} ({config.globalVoicePreset || 'natural'})
                  </option>
                  {TTS_QUALITY_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.id === 'natural'
                        ? t('admin.tts.qualityNatural')
                        : preset.id === 'stable'
                          ? t('admin.tts.qualityStable')
                          : t('admin.tts.qualityExpressive')}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-[11px] text-muted-foreground">
                  {t('streaming.locutor.qualityHint')}
                </p>
              </div>
            </div>
          )}

          <p className="rounded-lg border border-border bg-secondary/40 px-3 py-2 text-[11px] text-muted-foreground">
            {config.provider === 'fish' ? t('streaming.locutor.fishNote') : t('streaming.locutor.voiceCacheNote')}
          </p>
        </div>
      </section>

      <section className="card space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{t('streaming.locutor.whenSection')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('streaming.locutor.frequencyNote')}
          </p>
        </div>
        <label className="flex items-center gap-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 rounded border-border bg-secondary"
          />
          {t('streaming.locutor.enable')}
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{t('streaming.locutor.presentEvery')}</label>
            <select value={every} onChange={(e) => setEvery(Number(e.target.value))} className={input} disabled={!enabled}>
              {[2, 3, 4, 5, 6, 7, 8, 9, 10].map((value) => (
                <option key={value} value={value}>{t('streaming.locutor.tracksCount', { count: value })}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{t('streaming.locutor.timeEvery')}</label>
            <select value={timeEveryMinutes} onChange={(e) => setTimeEveryMinutes(Number(e.target.value))} className={input}>
              {INTERVALS.map((value) => (
                <option key={value} value={value}>{value === 0 ? t('streaming.locutor.disabledF') : t('streaming.locutor.minutes', { count: value })}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-muted-foreground">{t('streaming.locutor.weatherEvery')}</label>
            <select value={weatherEveryMinutes} onChange={(e) => setWeatherEveryMinutes(Number(e.target.value))} className={input}>
              {INTERVALS.map((value) => (
                <option key={value} value={value}>{value === 0 ? t('streaming.locutor.disabledM') : t('streaming.locutor.minutes', { count: value })}</option>
              ))}
            </select>
          </div>
        </div>
      </section>

      <section className="card space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-foreground">{t('streaming.locutor.phrasesSection')}</h2>
            <p className="text-sm text-muted-foreground">
              {t('streaming.locutor.phrasesNote')}
            </p>
          </div>
          <button
            type="button"
            onClick={addPhrase}
            disabled={phrases.length >= 20}
            className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs text-foreground hover:border-brand hover:text-brand disabled:opacity-40"
          >
            <PlusIcon className="h-3.5 w-3.5" />
            {t('streaming.locutor.add')}
          </button>
        </div>
        <div className="space-y-2">
          {phrases.map((phrase, index) => (
            <div key={index} className="flex items-start gap-2">
              <textarea
                value={phrase}
                onChange={(e) => updatePhrase(index, e.target.value)}
                rows={2}
                className={`${input} resize-none`}
                maxLength={240}
              />
              <button
                type="button"
                onClick={() => removePhrase(index)}
                disabled={phrases.length <= 1}
                className="mt-1 rounded-lg border border-border p-2 text-muted-foreground hover:text-red-300 disabled:opacity-30"
                aria-label={t('streaming.locutor.removePhrase')}
              >
                <Trash2Icon className="h-4 w-4" />
              </button>
            </div>
          ))}
        </div>
        <p className="text-[11px] text-muted-foreground">
          {t('streaming.locutor.phraseFallbackNote')}
        </p>
      </section>

      <section className="card space-y-4">
        <div>
          <h2 className="text-lg font-semibold text-foreground">{t('streaming.locutor.saveSection')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('streaming.locutor.saveSectionNote')}
          </p>
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving || applying}
            className="flex items-center gap-2 rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:border-brand hover:text-brand disabled:opacity-50"
          >
            <SaveIcon className="h-4 w-4" />
            {saving ? t('streaming.locutor.saving') : t('streaming.locutor.saveChanges')}
          </button>
          <button
            type="button"
            onClick={() => void applyAutoDj()}
            disabled={applying || saving}
            className="flex items-center gap-2 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:opacity-50"
          >
            <PlayIcon className="h-4 w-4" />
            {applying
              ? t('streaming.locutor.preparing')
              : enabled
                ? t('streaming.locutor.saveApply')
                : t('streaming.locutor.enableAndApply')}
          </button>
        </div>
        {!enabled && (
          <p className="text-[11px] text-brand">{t('streaming.locutor.enableOnApply')}</p>
        )}
        <p className="text-[11px] text-muted-foreground">
          {t('streaming.locutor.autodjNote')}
        </p>
        {applyMessage && <p className="text-xs text-green-300">{applyMessage}</p>}
        {error && <p className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">{error}</p>}
      </section>

      <section className="card flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-foreground">{t('streaming.locutor.freeSection')}</p>
          <p className="text-xs text-muted-foreground">{t('streaming.locutor.freeNote')}</p>
        </div>
        <Link href="/dashboard/streaming/live" className="text-sm font-medium text-brand hover:underline">
          {t('streaming.locutor.goConsole')}
        </Link>
      </section>

      <AutoDjProgressModal
        state={applyState}
        onClose={closeApplyModal}
        onConfirm={() => void applyAutoDj({ allowLarge: true })}
      />
    </div>
  )
}
