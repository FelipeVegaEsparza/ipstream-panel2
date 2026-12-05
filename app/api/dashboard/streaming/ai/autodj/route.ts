// =====================================================
// /api/dashboard/streaming/ai/autodj
// Presentador IA del AutoDJ: prepara las locuciones de una playlist (por
// defecto la activa) en su propio set, sin borrar las de las demás.
//
// La generación corre en segundo plano (puede tardar varios minutos). El POST
// devuelve un jobId y el panel consulta el progreso con GET ?jobId=...
// =====================================================

import { NextRequest, NextResponse } from 'next/server'
import { requireStreamingClient, StreamingAuthError } from '@/lib/streaming-auth'
import { StreamingAgentError } from '@/lib/streaming-client'
import { AiAutodjError } from '@/lib/ai-autodj'
import {
  getAiAutodjJob,
  getRunningAiAutodjJob,
  startAiAutodjJob,
} from '@/lib/ai-autodj-jobs'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  try {
    const ctx = await requireStreamingClient()
    if (!ctx.hasRadioStream) {
      return NextResponse.json({ error: 'no_radio_stream' }, { status: 404 })
    }

    const jobId = request.nextUrl.searchParams.get('jobId')
    const job = jobId
      ? await getAiAutodjJob(ctx.clientId, jobId)
      : await getRunningAiAutodjJob(ctx.clientId)

    return NextResponse.json({ job: job ?? null })
  } catch (err) {
    if (err instanceof StreamingAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode })
    }
    console.error('[ai/autodj GET]', err)
    return NextResponse.json(
      { error: 'internal_error', message: err instanceof Error ? err.message : 'Error interno' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await requireStreamingClient()
    if (!ctx.hasRadioStream) {
      return NextResponse.json({ error: 'no_radio_stream' }, { status: 404 })
    }

    const body = await request.json().catch(() => ({}))
    const playlistId =
      typeof body?.playlistId === 'string' && body.playlistId ? body.playlistId : null
    const every = body?.every === undefined ? undefined : Number(body.every)
    const allowLarge = body?.allowLarge === true

    const job = await startAiAutodjJob({
      clientId: ctx.clientId,
      playlistId,
      every,
      allowLarge,
    })

    return NextResponse.json({ ok: true, job }, { status: 202 })
  } catch (err) {
    if (err instanceof StreamingAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode })
    }
    if (err instanceof AiAutodjError) {
      return NextResponse.json(
        { error: err.code, message: err.message },
        { status: err.status }
      )
    }
    if (err instanceof StreamingAgentError) {
      return NextResponse.json({ error: 'agent_error', message: err.message }, { status: 502 })
    }
    console.error('[ai/autodj]', err)
    return NextResponse.json(
      { error: 'internal_error', message: err instanceof Error ? err.message : 'Error interno' },
      { status: 500 }
    )
  }
}
