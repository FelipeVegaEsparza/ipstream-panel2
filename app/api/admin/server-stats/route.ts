import { NextResponse } from 'next/server'
import { getSession } from '@/lib/session'
import { getLocalAgentTarget } from '@/lib/streaming-servers'
import { getLocalHostStats } from '@/lib/local-host-stats'

export const dynamic = 'force-dynamic'

/**
 * Stats del host del panel.
 * Se piden al agente local (que además informa los contenedores activos) y,
 * si no está disponible, se leen del propio host. No se usa el "servidor por
 * defecto" porque ese es un nodo remoto y la tarjeta es del servidor del panel.
 */
export async function GET() {
  const session = await getSession()
  if (!session?.user || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const local = getLocalAgentTarget()
  if (local) {
    try {
      const res = await fetch(`${local.baseUrl}/api/admin/host-stats`, {
        headers: { Authorization: `Bearer ${local.token}` },
        signal: AbortSignal.timeout(6000),
      })
      if (res.ok) {
        return NextResponse.json(await res.json())
      }
    } catch {
      // el agente local no responde: se cae a las stats del propio host
    }
  }

  try {
    return NextResponse.json(await getLocalHostStats())
  } catch (err) {
    console.error('[admin/server-stats GET]', err)
    return NextResponse.json({ error: 'host_stats_unavailable' }, { status: 502 })
  }
}
