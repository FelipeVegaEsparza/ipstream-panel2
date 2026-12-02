// =====================================================
// /api/webhooks/flow/return — regreso del usuario desde Flow
// =====================================================
// Flow redirige aquí con `?token=...` después de pagar (o cancelar). Se
// confirma el estado y se vuelve al panel con el resultado. GET y POST porque
// el retorno puede llegar por cualquiera de los dos métodos.

import { NextRequest, NextResponse } from 'next/server'
import { getFlowPaymentStatus } from '@/lib/flow'
import { markPaymentPaid } from '@/lib/billing-payments'
import { panelOrigin } from '@/lib/panel-origin'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

async function handle(request: NextRequest) {
  const token =
    request.nextUrl.searchParams.get('token') ||
    (await request.formData().catch(() => null))?.get('token')?.toString() ||
    ''

  let paid = false
  if (token) {
    try {
      const status = await getFlowPaymentStatus(token)
      if (status.status === 2 && status.commerceOrder) {
        await markPaymentPaid(status.commerceOrder, {
          method: 'flow',
          transactionId: status.flowOrder || token,
        })
        paid = true
      }
    } catch (error) {
      console.error('[webhooks/flow/return] no se pudo confirmar:', error)
    }
  }

  const url = new URL('/dashboard/payments', panelOrigin(request))
  url.searchParams.set('flow', paid ? 'ok' : 'pending')
  return NextResponse.redirect(url, { status: 303 })
}

export async function GET(request: NextRequest) {
  return handle(request)
}

export async function POST(request: NextRequest) {
  return handle(request)
}
