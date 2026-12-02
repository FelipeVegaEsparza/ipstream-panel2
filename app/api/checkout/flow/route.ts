import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { getEffectiveClientFromRequest } from '@/lib/getEffectiveClient'
import { createFlowPayment, flowEnabled, isFlowCurrency, FLOW_MIN_AMOUNT } from '@/lib/flow'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function panelOrigin(request: NextRequest): string {
  if (process.env.NEXTAUTH_URL) {
    try {
      return new URL(process.env.NEXTAUTH_URL).origin
    } catch {}
  }
  const proto = request.headers.get('x-forwarded-proto') || 'https'
  const host = request.headers.get('host') || 'localhost:3000'
  return `${proto}://${host}`
}

/** Crea un pago en Flow (CLP) para un pago pendiente del cliente. */
export async function POST(request: NextRequest) {
  const effective = await getEffectiveClientFromRequest(request)
  if (!effective) return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
  if (!(await flowEnabled())) {
    return NextResponse.json({ error: 'Flow no está configurado' }, { status: 400 })
  }

  const { paymentId } = await request.json().catch(() => ({}))
  if (!paymentId) return NextResponse.json({ error: 'paymentId requerido' }, { status: 400 })

  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, clientId: effective.clientId },
  })
  if (!payment) return NextResponse.json({ error: 'Pago no encontrado' }, { status: 404 })
  if (payment.status !== 'pending' && payment.status !== 'failed') {
    return NextResponse.json({ error: 'El pago no está pendiente' }, { status: 400 })
  }
  if (!isFlowCurrency(payment.currency)) {
    return NextResponse.json(
      { error: `Flow solo procesa CLP (este pago está en ${payment.currency}). Usa PayPal.` },
      { status: 400 }
    )
  }
  if (payment.amount < FLOW_MIN_AMOUNT) {
    return NextResponse.json(
      { error: `Flow exige un monto mínimo de ${FLOW_MIN_AMOUNT} CLP` },
      { status: 400 }
    )
  }

  const client = await prisma.client.findUnique({
    where: { id: effective.clientId },
    select: { name: true, user: { select: { email: true } } },
  })
  const email = client?.user?.email || ''
  if (!email) {
    return NextResponse.json(
      { error: 'La cuenta no tiene email: Flow lo necesita para el pago' },
      { status: 400 }
    )
  }

  const origin = panelOrigin(request)
  try {
    const result = await createFlowPayment({
      commerceOrder: payment.id,
      subject: payment.description || `Pago ${payment.currency === 'USD' ? 'USD' : 'CLP'} · ${client?.name || 'Radio'}`,
      amount: payment.amount,
      email,
      urlConfirmation: `${origin}/api/webhooks/flow`,
      urlReturn: `${origin}/api/webhooks/flow/return`,
    })
    return NextResponse.json({ redirectUrl: result.redirectUrl, token: result.token })
  } catch (error) {
    console.error('[checkout/flow] error creando el pago:', error)
    return NextResponse.json({ error: (error as Error).message }, { status: 502 })
  }
}
