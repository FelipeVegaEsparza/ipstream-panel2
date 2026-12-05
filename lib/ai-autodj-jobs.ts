// =====================================================
// Trabajos de "Aplicar al AutoDJ" (locuciones IA).
//
// La generación puede tardar varios minutos (una locución por bloque). En vez
// de mantener la request HTTP abierta, el trabajo corre en segundo plano y su
// progreso se guarda en la DB. Así:
//   - El panel (cluster, varios workers) puede consultarlo desde cualquier
//     worker con un simple polling.
//   - Si el usuario recarga la página, el trabajo sigue y el modal se puede
//     restaurar.
//   - Si un worker muere, el estado queda "running" pero se detecta como
//     estancado y se informa como error al cliente.
// =====================================================

import type { AiAutodjJob, Prisma } from '@prisma/client'
import { prisma } from './prisma'
import {
  cleanupLegacyAiJingles,
  preparePlaylistIntros,
  resolvePlaylistIntrosPlan,
  type PlaylistIntroProgress,
} from './ai-autodj'

/** Sin avances durante este tiempo, se considera que el trabajo se perdió. */
const STALE_MS = 5 * 60_000
/** Los trabajos terminados se conservan un tiempo corto para diagnóstico. */
const KEEP_FINISHED_MS = 2 * 24 * 60 * 60_000
const MAX_ERROR_CHARS = 2000

export type AiAutodjJobStatus = 'running' | 'done' | 'error'
export type AiAutodjJobStage = 'preparing' | 'generating' | 'promoting' | 'done'

export interface AiAutodjJobView {
  id: string
  clientId: string
  playlistId: string
  playlistName: string | null
  status: AiAutodjJobStatus
  stage: AiAutodjJobStage
  total: number
  completed: number
  generated: number
  totalCharacters: number
  remaining: number
  percent: number
  message: string | null
  error: string | null
  startedAt: string
  finishedAt: string | null
}

const STAGES: AiAutodjJobStage[] = ['preparing', 'generating', 'promoting', 'done']

function normalizeStatus(status: string): AiAutodjJobStatus {
  return status === 'done' || status === 'error' ? status : 'running'
}

function normalizeStage(stage: string): AiAutodjJobStage {
  return STAGES.find((value) => value === stage) ?? 'preparing'
}

function isStale(job: AiAutodjJob, now = Date.now()): boolean {
  return job.status === 'running' && now - job.updatedAt.getTime() > STALE_MS
}

function toView(job: AiAutodjJob): AiAutodjJobView {
  const stale = isStale(job)
  const status: AiAutodjJobStatus = stale ? 'error' : normalizeStatus(job.status)
  const total = Math.max(0, job.total)
  const completed = total > 0 ? Math.min(Math.max(0, job.completed), total) : Math.max(0, job.completed)
  const percent =
    status === 'done' ? 100 : total > 0 ? Math.min(100, Math.round((completed / total) * 100)) : 0

  return {
    id: job.id,
    clientId: job.clientId,
    playlistId: job.playlistId,
    playlistName: job.playlistName,
    status,
    stage: status === 'done' ? 'done' : normalizeStage(job.stage),
    total,
    completed,
    generated: job.generated,
    totalCharacters: job.totalCharacters,
    remaining: job.remaining,
    percent,
    message: stale ? null : job.message,
    error: stale
      ? 'La generación se interrumpió antes de terminar. Volvé a intentarlo.'
      : job.error,
    startedAt: job.startedAt.toISOString(),
    finishedAt: job.finishedAt ? job.finishedAt.toISOString() : null,
  }
}

async function updateJob(
  jobId: string,
  data: Prisma.AiAutodjJobUpdateInput
): Promise<void> {
  try {
    await prisma.aiAutodjJob.update({ where: { id: jobId }, data })
  } catch (err) {
    console.warn('[ai-autodj-jobs] no se pudo actualizar el trabajo', jobId, err)
  }
}

async function runJob(
  jobId: string,
  input: {
    clientId: string
    playlistId?: string | null
    every?: number
    allowLarge?: boolean
  }
): Promise<void> {
  // Serializa las escrituras de progreso para que nunca retroceda el contador.
  let progressChain: Promise<void> = Promise.resolve()
  const onProgress = (progress: PlaylistIntroProgress) => {
    progressChain = progressChain.then(() =>
      updateJob(jobId, {
        stage: progress.stage,
        total: progress.total,
        completed: progress.completed,
      })
    )
    return progressChain
  }

  try {
    // Limpieza del esquema viejo de jingles IA (idempotente, no crítica).
    await cleanupLegacyAiJingles(input.clientId)

    const result = await preparePlaylistIntros({
      clientId: input.clientId,
      playlistId: input.playlistId,
      every: input.every,
      force: true,
      allowLarge: input.allowLarge,
      onProgress,
    })

    await progressChain
    await updateJob(jobId, {
      status: 'done',
      stage: 'done',
      total: result.generated,
      completed: result.generated,
      generated: result.generated,
      totalCharacters: result.totalCharacters,
      remaining: result.remaining,
      message: `AutoDJ preparado: ${result.generated} intros antes de sus temas.`,
      error: null,
      finishedAt: new Date(),
    })
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, MAX_ERROR_CHARS)
    console.error('[ai-autodj-jobs] falló la generación', jobId, message)
    await progressChain
    await updateJob(jobId, { status: 'error', error: message, finishedAt: new Date() })
  }
}

/**
 * Crea (y lanza en segundo plano) el trabajo de preparación del AutoDJ.
 * Resuelve y valida la playlist antes de encolar, así los errores de
 * configuración (sin playlist, shuffle, playlist corta) se devuelven al
 * instante. Si ya hay un trabajo vigente para esa playlist, lo reutiliza.
 */
export async function startAiAutodjJob(input: {
  clientId: string
  playlistId?: string | null
  every?: number
  allowLarge?: boolean
}): Promise<AiAutodjJobView> {
  const plan = await resolvePlaylistIntrosPlan({
    clientId: input.clientId,
    playlistId: input.playlistId,
    every: input.every,
    allowLarge: input.allowLarge,
  })
  const now = Date.now()

  const running = await prisma.aiAutodjJob.findFirst({
    where: {
      clientId: input.clientId,
      playlistId: plan.playlistId,
      status: 'running',
      updatedAt: { gte: new Date(now - STALE_MS) },
    },
    orderBy: { startedAt: 'desc' },
  })
  if (running) return toView(running)

  // Cierra trabajos viejos de la misma playlist que quedaron colgados (worker
  // reiniciado) y limpia el historial ya terminado.
  await prisma.aiAutodjJob
    .updateMany({
      where: { playlistId: plan.playlistId, status: 'running' },
      data: {
        status: 'error',
        error: 'Reemplazado por una nueva generación.',
        finishedAt: new Date(),
      },
    })
    .catch(() => undefined)
  await prisma.aiAutodjJob
    .deleteMany({
      where: {
        clientId: input.clientId,
        status: { not: 'running' },
        startedAt: { lt: new Date(now - KEEP_FINISHED_MS) },
      },
    })
    .catch(() => undefined)

  const job = await prisma.aiAutodjJob.create({
    data: {
      clientId: input.clientId,
      playlistId: plan.playlistId,
      playlistName: plan.playlistName,
      status: 'running',
      stage: 'preparing',
      total: plan.total,
    },
  })

  // Intencionalmente no se espera: la request responde y el progreso se
  // consulta por polling mientras el worker sigue generando.
  void runJob(job.id, {
    clientId: input.clientId,
    playlistId: plan.playlistId,
    every: plan.every,
    allowLarge: input.allowLarge,
  })

  return toView(job)
}

/** Devuelve un trabajo del cliente (para el polling del modal). */
export async function getAiAutodjJob(
  clientId: string,
  jobId: string
): Promise<AiAutodjJobView | null> {
  const job = await prisma.aiAutodjJob.findFirst({ where: { id: jobId, clientId } })
  return job ? toView(job) : null
}

/** Trabajo vigente del cliente, para restaurar el modal tras recargar. */
export async function getRunningAiAutodjJob(
  clientId: string
): Promise<AiAutodjJobView | null> {
  const job = await prisma.aiAutodjJob.findFirst({
    where: {
      clientId,
      status: 'running',
      updatedAt: { gte: new Date(Date.now() - STALE_MS) },
    },
    orderBy: { startedAt: 'desc' },
  })
  return job ? toView(job) : null
}
