'use client'

import { useEffect } from 'react'
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  CircleIcon,
  Loader2Icon,
  SparklesIcon,
  XCircleIcon,
} from 'lucide-react'
import { useDashboardI18n } from '@/components/providers/DashboardI18nProvider'

export type AutoDjApplyPhase = 'confirm' | 'saving' | 'running' | 'done' | 'error'
export type AutoDjApplyStage = 'preparing' | 'generating' | 'promoting' | 'done'

export interface AutoDjApplyState {
  open: boolean
  phase: AutoDjApplyPhase
  jobId: string | null
  playlistName: string | null
  total: number
  completed: number
  stage: AutoDjApplyStage
  generated: number
  message: string | null
  /** Código del error del backend (p. ej. large_playlist_confirmation_required). */
  errorCode: string | null
  /** Paso donde falló, para marcar el checklist correcto. */
  failedAt: 'save' | 'job' | null
  /** Aviso transitorio mientras se reintenta el polling (p. ej. sin red). */
  notice: 'network' | null
}

export const EMPTY_APPLY_STATE: AutoDjApplyState = {
  open: false,
  phase: 'saving',
  jobId: null,
  playlistName: null,
  total: 0,
  completed: 0,
  stage: 'preparing',
  generated: 0,
  message: null,
  errorCode: null,
  failedAt: null,
  notice: null,
}

type StepState = 'pending' | 'active' | 'done' | 'error'

function StepRow({ label, state }: { label: string; state: StepState }) {
  return (
    <li className="flex items-center gap-2 text-sm">
      {state === 'done' ? (
        <CheckCircle2Icon className="h-4 w-4 shrink-0 text-[color:var(--success-500)]" />
      ) : state === 'active' ? (
        <Loader2Icon className="h-4 w-4 shrink-0 animate-spin text-brand" />
      ) : state === 'error' ? (
        <XCircleIcon className="h-4 w-4 shrink-0 text-red-400" />
      ) : (
        <CircleIcon className="h-4 w-4 shrink-0 text-muted-foreground/40" />
      )}
      <span
        className={
          state === 'pending'
            ? 'text-muted-foreground'
            : state === 'error'
              ? 'text-red-300'
              : 'text-foreground'
        }
      >
        {label}
      </span>
    </li>
  )
}

function stepStates(state: AutoDjApplyState): {
  save: StepState
  generate: StepState
  apply: StepState
} {
  const { phase, stage } = state
  if (phase === 'done') return { save: 'done', generate: 'done', apply: 'done' }

  if (phase === 'error') {
    if (state.failedAt === 'save') return { save: 'error', generate: 'pending', apply: 'pending' }
    if (stage === 'promoting') return { save: 'done', generate: 'done', apply: 'error' }
    return { save: 'done', generate: 'error', apply: 'pending' }
  }

  if (phase === 'saving') return { save: 'active', generate: 'pending', apply: 'pending' }
  if (stage === 'promoting') return { save: 'done', generate: 'done', apply: 'active' }
  return { save: 'done', generate: 'active', apply: 'pending' }
}

export function AutoDjProgressModal({
  state,
  onClose,
  onConfirm,
}: {
  state: AutoDjApplyState
  onClose: () => void
  onConfirm?: () => void
}) {
  const { t } = useDashboardI18n()
  const confirming = state.open && state.phase === 'confirm'
  const running = state.open && (state.phase === 'saving' || state.phase === 'running')

  useEffect(() => {
    if (!state.open) return
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.body.style.overflow = previous
    }
  }, [state.open])

  useEffect(() => {
    if (!state.open) return
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !running) onClose()
    }
    document.addEventListener('keydown', handler)
    return () => document.removeEventListener('keydown', handler)
  }, [state.open, running, onClose])

  if (!state.open) return null

  const steps = stepStates(state)
  const percent =
    state.phase === 'done'
      ? 100
      : state.stage === 'promoting'
        ? 100
        : state.total > 0
          ? Math.min(100, Math.round((state.completed / state.total) * 100))
          : 0

  const statusLabel =
    state.phase === 'confirm'
      ? t('streaming.locutor.progressConfirmTitle')
      : state.phase === 'saving'
        ? t('streaming.locutor.progressSaving')
        : state.phase === 'done'
          ? t('streaming.locutor.progressDoneTitle')
          : state.phase === 'error'
            ? state.failedAt === 'save'
              ? t('streaming.locutor.saveError')
              : t('streaming.locutor.autodjError')
            : state.stage === 'promoting'
              ? t('streaming.locutor.progressPromoting')
              : state.stage === 'preparing'
                ? t('streaming.locutor.progressPreparing')
                : t('streaming.locutor.progressIntroCount', {
                    completed: state.completed,
                    total: state.total,
                  })

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/70" aria-hidden="true" />

      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="autodj-progress-title"
        className="relative w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-soft"
      >
        <div className="flex items-start gap-3">
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-brand/30 bg-brand/10">
            {state.phase === 'done' ? (
              <CheckCircle2Icon className="h-5 w-5 text-[color:var(--success-500)]" />
            ) : state.phase === 'error' ? (
              <XCircleIcon className="h-5 w-5 text-red-400" />
            ) : state.phase === 'confirm' ? (
              <AlertTriangleIcon className="h-5 w-5 text-amber-400" />
            ) : (
              <SparklesIcon className="h-5 w-5 text-brand" />
            )}
          </span>
          <div className="min-w-0">
            <h2 id="autodj-progress-title" className="text-base font-semibold text-foreground">
              {t('streaming.locutor.progressTitle')}
            </h2>
            {state.playlistName && (
              <p className="truncate text-xs text-muted-foreground">
                {t('streaming.locutor.progressPlaylist', { name: state.playlistName })}
              </p>
            )}
          </div>
        </div>

        <p className="mt-4 text-sm font-medium text-foreground">{statusLabel}</p>

        {confirming ? (
          <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-foreground">
            {state.message || t('streaming.locutor.confirmLargeHint')}
          </p>
        ) : (
          <>
            <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-secondary">
              <div
                className={`h-full rounded-full bg-brand transition-all duration-500 ${
                  state.phase === 'saving' ? 'w-1/3 animate-pulse' : ''
                }`}
                style={state.phase === 'saving' ? undefined : { width: `${percent}%` }}
              />
            </div>

            <ul className="mt-4 space-y-2">
              <StepRow label={t('streaming.locutor.progressStepSave')} state={steps.save} />
              <StepRow label={t('streaming.locutor.progressStepGenerate')} state={steps.generate} />
              <StepRow label={t('streaming.locutor.progressStepApply')} state={steps.apply} />
            </ul>
          </>
        )}

        {running && (
          <div className="mt-4 rounded-lg border border-brand/30 bg-brand/5 px-3 py-2">
            <p className="text-xs font-medium text-foreground">
              {t('streaming.locutor.progressDoNotClose')}
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              {t('streaming.locutor.progressMayTake')}
            </p>
            {state.notice === 'network' && (
              <p className="mt-1 text-[11px] text-red-300">
                {t('streaming.locutor.progressNetwork')}
              </p>
            )}
          </div>
        )}

        {state.phase === 'done' && (
          <p className="mt-4 rounded-lg border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground">
            {t('streaming.locutor.progressDoneText', { count: state.generated || state.total })}
          </p>
        )}

        {state.phase === 'error' && (
          <p className="mt-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
            {state.message || t('streaming.locutor.autodjError')}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-2">
          {confirming && onConfirm ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-border px-4 py-2 text-sm font-medium text-foreground hover:border-brand hover:text-brand"
              >
                {t('common.cancel')}
              </button>
              <button
                type="button"
                onClick={onConfirm}
                className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-90"
              >
                {t('streaming.locutor.confirmLarge')}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={onClose}
              disabled={running}
              className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {running ? t('streaming.locutor.preparing') : t('streaming.locutor.progressClose')}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
