import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/session'
import { prisma } from '@/lib/prisma'
import { generateSubscriptionPayments } from '@/lib/payment-generator'
import { SUBSCRIPTION_STATUS } from '@/lib/subscription-status'

export async function POST(request: NextRequest) {
  try {
    const session = await getSession()
    
    if (!session?.user || session.user.role !== 'ADMIN') {
      return NextResponse.json({ error: 'No autorizado' }, { status: 401 })
    }

    const { clientId, planId, startDate, currency: rawCurrency } = await request.json()

    if (!clientId || !planId) {
      return NextResponse.json({ error: 'ClientId y PlanId son requeridos' }, { status: 400 })
    }

    // Validar fecha de inicio si se proporciona
    if (startDate) {
      const start = new Date(startDate)
      
      if (isNaN(start.getTime())) {
        return NextResponse.json({ error: 'Fecha de inicio inválida' }, { status: 400 })
      }
    }

    // Verificar que el cliente existe
    const client = await prisma.client.findUnique({
      where: { id: clientId },
      include: { user: { select: { isActive: true } } }
    })

    if (!client) {
      return NextResponse.json({ error: 'Cliente no encontrado' }, { status: 404 })
    }

    // Verificar que el plan existe y está activo
    const plan = await prisma.plan.findUnique({
      where: { id: planId }
    })

    if (!plan || !plan.isActive) {
      return NextResponse.json({ error: 'Plan no encontrado o inactivo' }, { status: 404 })
    }

    // Moneda de facturación: por defecto la del plan (CLP), pero el admin puede
    // elegir una de las monedas cargadas en PlanPrice (p. ej. USD, para que el
    // cliente pueda pagar con PayPal: PayPal no soporta CLP).
    const requested = typeof rawCurrency === 'string' ? rawCurrency.trim().toUpperCase() : ''
    let billingCurrency = plan.currency
    let billingAmount = plan.price
    if (requested && requested !== plan.currency.toUpperCase()) {
      const alt = await prisma.planPrice.findUnique({
        where: { planId_currency: { planId: plan.id, currency: requested } },
      })
      if (!alt) {
        return NextResponse.json(
          { error: 'Ese plan no tiene precio en la moneda solicitada' },
          { status: 400 }
        )
      }
      billingCurrency = alt.currency
      billingAmount = alt.amount
    }

    // Usar transacción para asignar plan y crear suscripción
    const result = await prisma.$transaction(async (tx) => {
      // Actualizar el cliente con el nuevo plan
      const updatedClient = await tx.client.update({
        where: { id: clientId },
        data: { planId: planId }
      })

      // Eliminar suscripción anterior si existe.
      // Subscription.clientId es @unique, así que solo puede existir UNA fila
      // por cliente: hay que borrarla (sus pagos se limpian con onDelete:
      // Cascade) antes de crear la nueva, o el create falla con P2002.
      await tx.subscription.deleteMany({
        where: { clientId: clientId }
      })

      // Crear nueva suscripción con fecha de inicio personalizada o automática
      let subscriptionStartDate: Date
      let subscriptionEndDate: Date
      
      if (startDate) {
        // Usar fecha de inicio personalizada
        subscriptionStartDate = new Date(startDate)
        subscriptionEndDate = new Date(startDate)
        
        // Calcular fecha de fin según el intervalo del plan
        if (plan.interval === 'monthly') {
          subscriptionEndDate.setMonth(subscriptionEndDate.getMonth() + 1)
        } else if (plan.interval === 'yearly') {
          subscriptionEndDate.setFullYear(subscriptionEndDate.getFullYear() + 1)
        }
      } else {
        // Usar fechas automáticas (comportamiento por defecto)
        subscriptionStartDate = new Date()
        subscriptionEndDate = new Date()
        
        // Calcular fecha de vencimiento según el intervalo del plan
        if (plan.interval === 'monthly') {
          subscriptionEndDate.setMonth(subscriptionEndDate.getMonth() + 1)
        } else if (plan.interval === 'yearly') {
          subscriptionEndDate.setFullYear(subscriptionEndDate.getFullYear() + 1)
        }
      }

      const subscription = await tx.subscription.create({
        data: {
          clientId: clientId,
          planId: planId,
          status: SUBSCRIPTION_STATUS.ACTIVE,
          startDate: subscriptionStartDate,
          endDate: subscriptionEndDate,
          billingCurrency,
        }
      })

      // Generar pagos desde la fecha de inicio hasta hoy, respetando el intervalo del plan
      const paymentsData = await generateSubscriptionPayments(
        tx,
        subscription.id,
        clientId,
        planId,
        subscriptionStartDate,
        subscriptionEndDate,
        billingAmount,
        billingCurrency,
        plan.interval as 'monthly' | 'yearly'
      )

      // Crear todos los pagos generados
      const payments = await Promise.all(
        paymentsData.map(paymentData => 
          tx.payment.create({ data: paymentData })
        )
      )

      return { client: updatedClient, subscription, payments }
    })

    // Aplicar cuotas de almacenamiento del plan + crear streams faltantes
    try {
      const { applyPlanQuotasToClient, ensureStreamsForServices } = await import('@/lib/signup')
      await applyPlanQuotasToClient(clientId, plan)
      await ensureStreamsForServices(clientId, plan.services || 'both', plan.defaultServerId)
    } catch {}

    // Las cuentas pendientes de activación reciben sus correos recién al activarse.
    if (client.user.isActive) {
      // Hook: se generan cuotas pendientes → aviso de cobro (tras el commit, aislado)
      try {
        const pending = (result.payments as any[])
          .filter((p) => p.status === 'pending')
          .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())[0]
        if (pending) {
          const { sendAccountEmail } = await import('@/lib/email-hooks')
          await sendAccountEmail(
            pending.clientId,
            { amount: pending.amount, currency: pending.currency, dueDate: pending.dueDate, description: pending.description },
            plan.name
          )
        }
      } catch {}

      // Hook: correo de bienvenida al contratar el plan (además de la boleta, aislado)
      try {
        const { sendWelcomeEmail } = await import('@/lib/email-hooks')
        await sendWelcomeEmail(clientId, plan.name)
      } catch {}
    }

    // Programa de referidos: la primera cuota nace completada; se dispara el
    // mismo hook que un pago confirmado para validar el referido de inmediato.
    try {
      const firstCompleted = (result.payments as any[])
        .filter((p) => p.status === 'completed')
        .sort((a, b) => new Date(a.dueDate).getTime() - new Date(b.dueDate).getTime())[0]
      if (firstCompleted) {
        const { onPaymentConfirmed } = await import('@/lib/referrals/validation')
        await onPaymentConfirmed(firstCompleted.id)
      }
    } catch (error) {
      console.error('[referrals] No se pudo validar la primera cuota:', error)
    }

    // Programa de referidos: si el cliente tenía crédito disponible, se
    // aplica a las cuotas recién generadas (sin alterar precios ni pagos).
    try {
      const { applyReferralCredits } = await import('@/lib/referrals/credit')
      await applyReferralCredits(clientId)
    } catch (error) {
      console.error('[referrals] No se pudo aplicar crédito al asignar plan:', error)
    }

    return NextResponse.json({
      message: 'Plan asignado exitosamente',
      client: result.client,
      subscription: result.subscription,
      payments: result.payments,
      paymentsCount: result.payments.length
    })

  } catch (error) {
    console.error('Error al asignar plan:', error)
    return NextResponse.json({ error: 'Error interno del servidor' }, { status: 500 })
  }
}