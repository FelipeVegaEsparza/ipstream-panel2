// =====================================================
// /api/admin/servers/host-stats — stats de host de TODOS los servidores
// =====================================================
// Consulta /api/admin/host-stats de cada agente de streaming (CPU, RAM,
// disco, uptime, contenedores) para mostrarlos en el monitor por servidor.
// El host del panel ya no corre el agente: para ese servidor las stats se leen
// del propio host (ver lib/local-host-stats.ts).

import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getServerTargetAny } from '@/lib/streaming-servers'
import { getLocalHostStats } from '@/lib/local-host-stats'
import { getSession } from '@/lib/session'

export const dynamic = 'force-dynamic'

/** ¿Este servidor es el host donde corre el panel? (agente local / legacy) */
function isPanelHost(server: { baseUrl: string; sshHost: string | null }): boolean {
  if (!server.sshHost) return true
  return /\/\/(agent|localhost|127\.0\.0\.1)(:|\/|$)/.test(server.baseUrl)
}

export async function GET() {
  const session = await getSession()
  if (!session?.user || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const servers = await prisma.streamingServer.findMany({ orderBy: { createdAt: 'asc' } })

  // Se sondean todos (también los desactivados): el host del panel ya no hace
  // streaming pero sus stats de CPU/RAM/disco siguen interesando. En paralelo
  // para no sumar 8 s por servidor cuando alguno no responde.
  const results = await Promise.all(
    servers.map(async (s) => {
      const target = await getServerTargetAny(s.id)
      let stats: any = null
      if (target) {
        try {
          const res = await fetch(`${target.baseUrl}/api/admin/host-stats`, {
            headers: { Authorization: `Bearer ${target.token}` },
            signal: AbortSignal.timeout(8000),
          })
          if (res.ok) stats = await res.json()
        } catch {
          stats = null
        }
      }

      // Host del panel sin agente: se leen las stats del propio host.
      if (!stats && isPanelHost(s)) {
        try {
          stats = { ...(await getLocalHostStats()), local: true }
        } catch {
          stats = null
        }
      }

      return { serverId: s.id, name: s.name, type: s.type, online: !!stats, stats }
    })
  )

  return NextResponse.json({ servers: results })
}
