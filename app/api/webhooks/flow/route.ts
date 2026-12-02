// =====================================================
// POST /api/webhooks/flow — confirmación server-to-server de Flow
// =====================================================
// Flow llama a esta URL con `token` cuando el pago cambia de estado. Se
// consulta getStatus (la fuente de verdad) y, si está pagado, se marca el
// pago del panel. Debe responder 200 rápido: si devuelve error, Flow reintenta.

import { NextRequest } from 'next/server'
import { getFlowPaymentStatus } from '@/lib/flow'
import { markPaymentPaid } from '@/lib/billing-payments'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  try {
    const form = await request.formData().catch(() => null)
    const fromForm = form ? String(form.get('token') || '') : ''
    const token = fromForm || request.nextUrl.searchParams.get('token') || ''
    if (!token) {
      console.warn('[webhooks/flow] llamada sin token')
      return new Response('missing token', { status: 400 })
    }

    const status = await getFlowPaymentStatus(token)
    if (status.status === 2 && status.commerceOrder) {
      await markPaymentPaid(status.commerceOrder, {
        method: 'flow',
        transactionId: status.flowOrder || token,
      })
      console.info('[webhooks/flow] pago confirmado', {
        paymentId: status.commerceOrder,
        flowOrder: status.flowOrder,
      })
    } else {
      console.info('[webhooks/flow] estado no pagado', { status: status.status })
    }

    return new Response('OK', { status: 200 })
  } catch (error) {
    // 500 para que Flow reintente: puede ser un corte momentáneo con su API.
    console.error('[webhooks/flow] error:', error)
    return new Response('error', { status: 500 })
  }
}
