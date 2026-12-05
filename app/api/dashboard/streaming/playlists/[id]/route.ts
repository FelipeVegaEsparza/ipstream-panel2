// =====================================================
// /api/dashboard/streaming/playlists/[id] — GET + PATCH + DELETE
// =====================================================

import { NextRequest, NextResponse } from 'next/server'
import { requireStreamingClient, StreamingAuthError } from '@/lib/streaming-auth'
import { streamingClient, StreamingAgentError } from '@/lib/streaming-client'
import { streamingPlaylistUpdateSchema } from '@/lib/validations'
import { prisma } from '@/lib/prisma'
import { MAX_INTROS } from '@/lib/ai-autodj'
import { computePlaylistIntrosKey } from '@/lib/ai-intros-key'
import { normalizePhrases } from '@/lib/live-console/presenter'

function parsePhrases(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((value): value is string => typeof value === 'string')
      : []
  } catch {
    return []
  }
}

export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const ctx = await requireStreamingClient()
    if (!ctx.hasRadioStream) {
      return NextResponse.json({ error: 'no_radio_stream' }, { status: 404 })
    }
    const [result, aiIntros, radioStream, client] = await Promise.all([
      streamingClient.getPlaylist(ctx.clientId, params.id),
      streamingClient
        .listAiIntros(ctx.clientId, params.id)
        .catch(() => ({ files: [] as string[], count: 0 })),
      prisma.radioStream.findUnique({
        where: { clientId: ctx.clientId },
        select: {
          aiPresenterEnabled: true,
          aiPresenterEvery: true,
          aiIntroPhrases: true,
          aiVoiceId: true,
          fishVoiceId: true,
          aiVoiceStyle: true,
          aiVoicePreset: true,
        },
      }),
      prisma.client.findUnique({
        where: { id: ctx.clientId },
        select: { name: true, basicData: { select: { projectName: true } } },
      }),
    ])

    const introTrackIds = new Set<string>()
    for (const file of aiIntros?.files || []) {
      const match = /^ia-\d+-([A-Za-z0-9_-]+)\.mp3$/i.exec(String(file))
      if (match) introTrackIds.add(match[1])
    }

    const entries = (result?.entries || []).map((entry: { trackId: string }) => ({
      ...entry,
      hasAiIntro: introTrackIds.has(entry.trackId),
    }))
    const every = Number(radioStream?.aiPresenterEvery) || 3
    const requiredIntros = entries.length > 0 ? Math.floor((entries.length - 1) / every) : 0
    const eligible =
      Boolean(radioStream?.aiPresenterEnabled) &&
      requiredIntros > 0 &&
      requiredIntros <= MAX_INTROS
    const station = client?.basicData?.projectName || client?.name || 'la radio'
    const phrases = normalizePhrases(parsePhrases(radioStream?.aiIntroPhrases))
    const computedKey = computePlaylistIntrosKey({
      station,
      every,
      phrases,
      trackIds: entries.map((entry: { trackId: string }) => entry.trackId),
      aiVoiceId: radioStream?.aiVoiceId ?? null,
      fishVoiceId: radioStream?.fishVoiceId ?? null,
      aiVoiceStyle: radioStream?.aiVoiceStyle ?? 0,
      aiVoicePreset: radioStream?.aiVoicePreset ?? null,
    })
    const stale = Boolean(result?.aiIntrosReadyAt) && result?.aiIntrosKey !== computedKey

    return NextResponse.json({
      ...result,
      entries,
      aiIntro: {
        enabled: Boolean(radioStream?.aiPresenterEnabled),
        every,
        maxIntros: MAX_INTROS,
        requiredIntros,
        eligible,
        count: introTrackIds.size,
        readyAt: result?.aiIntrosReadyAt ?? null,
        error: result?.aiIntrosError ?? null,
        stale,
      },
    })
  } catch (err) {
    if (err instanceof StreamingAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode })
    }
    if (err instanceof StreamingAgentError) {
      return NextResponse.json({ error: 'agent_error', message: err.message }, { status: 502 })
    }
    console.error('[streaming/playlists GET]', err)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const ctx = await requireStreamingClient()
    if (!ctx.hasRadioStream) {
      return NextResponse.json({ error: 'no_radio_stream' }, { status: 404 })
    }
    const body = await request.json().catch(() => ({}))
    const parsed = streamingPlaylistUpdateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({
        error: 'validation_error',
        details: parsed.error.flatten(),
      }, { status: 400 })
    }
    const result = await streamingClient.updatePlaylist(ctx.clientId, params.id, {
      ...parsed.data,
      // El modo aleatorio en vivo se retiró: el orden real vive en
      // playlist_entries y se modifica con "Barajar orden".
      shuffle: false,
    })
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof StreamingAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode })
    }
    if (err instanceof StreamingAgentError) {
      return NextResponse.json({ error: 'agent_error', message: err.message }, { status: 502 })
    }
    console.error('[streaming/playlists PATCH]', err)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    const ctx = await requireStreamingClient()
    if (!ctx.hasRadioStream) {
      return NextResponse.json({ error: 'no_radio_stream' }, { status: 404 })
    }
    const result = await streamingClient.deletePlaylist(ctx.clientId, params.id)
    return NextResponse.json(result)
  } catch (err) {
    if (err instanceof StreamingAuthError) {
      return NextResponse.json({ error: err.message }, { status: err.statusCode })
    }
    if (err instanceof StreamingAgentError) {
      return NextResponse.json({ error: 'agent_error', message: err.message }, { status: 502 })
    }
    console.error('[streaming/playlists DELETE]', err)
    return NextResponse.json({ error: 'internal_error' }, { status: 500 })
  }
}
