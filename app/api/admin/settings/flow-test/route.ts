// =====================================================
// POST /api/admin/settings/flow-test — prueba de credenciales de Flow
// =====================================================

import { NextResponse } from 'next/server'
import { getSession } from '@/lib/session'
import { invalidateFlowConfig } from '@/lib/flow-config'
import { testFlowCredentials } from '@/lib/flow'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST() {
  const session = await getSession()
  if (!session?.user || session.user.role !== 'ADMIN') {
    return NextResponse.json({ ok: false, message: 'No autorizado' }, { status: 401 })
  }

  // Se refresca la config por si el admin acaba de guardar credenciales.
  invalidateFlowConfig()
  const result = await testFlowCredentials()
  return NextResponse.json(result, { status: result.ok ? 200 : 400 })
}
