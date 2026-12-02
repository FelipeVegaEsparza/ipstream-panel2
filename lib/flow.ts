// =====================================================
// Flow (Chile) — API de pagos, moneda CLP
// =====================================================
// Autenticación: cada request se firma con HMAC-SHA256 sobre la concatenación
// de los parámetros ordenados alfabéticamente (nombre+valor), y la firma va en
// el parámetro `s`. Sin credenciales configuradas la UI no ofrece Flow.
//
// Flujo: create → redirigir a `url?token=...` → Flow llama server-to-server a
// urlConfirmation (POST token) y devuelve al usuario a urlReturn. En ambos
// casos se confirma con getStatus (status 2 = pagado) y se marca el pago.

import crypto from 'crypto'
import { getFlowConfig } from './flow-config'

/** Flow exige un monto mínimo (350 CLP). */
export const FLOW_MIN_AMOUNT = 350

export function isFlowCurrency(currency: string): boolean {
  return String(currency || '').toUpperCase() === 'CLP'
}

function apiBase(env: string): string {
  return env === 'production' ? 'https://www.flow.cl/api' : 'https://sandbox.flow.cl/api'
}

/** Firma los parámetros: HMAC-SHA256 de "clave1valor1clave2valor2..." */
export function signFlowParams(
  params: Record<string, string | number>,
  secretKey: string
): string {
  const keys = Object.keys(params).sort()
  let toSign = ''
  for (const key of keys) toSign += key + String(params[key])
  return crypto.createHmac('sha256', secretKey).update(toSign).digest('hex')
}

interface FlowError {
  code?: number
  message?: string
}

async function flowRequest<T = Record<string, unknown>>(
  path: string,
  params: Record<string, string | number>,
  method: 'GET' | 'POST' = 'POST'
): Promise<T> {
  const cfg = await getFlowConfig()
  if (!cfg.enabled) throw new Error('flow_not_configured')

  const signed = { apiKey: cfg.apiKey, ...params }
  const signature = signFlowParams(signed, cfg.secretKey)
  const url = `${apiBase(cfg.env)}${path}`

  let res: Response
  if (method === 'GET') {
    const query = new URLSearchParams()
    for (const [k, v] of Object.entries(signed)) query.set(k, String(v))
    query.set('s', signature)
    res = await fetch(`${url}?${query.toString()}`, {
      signal: AbortSignal.timeout(20000),
      cache: 'no-store',
    })
  } else {
    const body = new URLSearchParams()
    for (const [k, v] of Object.entries(signed)) body.set(k, String(v))
    body.set('s', signature)
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(20000),
      cache: 'no-store',
    })
  }

  const data = (await res.json().catch(() => ({}))) as T & FlowError
  if (!res.ok) {
    const message = data?.message || `Flow respondió HTTP ${res.status}`
    throw new Error(message)
  }
  return data
}

export interface CreateFlowPaymentInput {
  commerceOrder: string
  subject: string
  amount: number
  email: string
  urlConfirmation: string
  urlReturn: string
}

export interface CreateFlowPaymentResult {
  token: string
  redirectUrl: string
  flowOrder?: string
}

export async function createFlowPayment(
  input: CreateFlowPaymentInput
): Promise<CreateFlowPaymentResult> {
  const data = await flowRequest<{ url: string; token: string; flowOrder?: string }>(
    '/payment/create',
    {
      commerceOrder: input.commerceOrder,
      subject: input.subject.slice(0, 120),
      currency: 'CLP',
      amount: Math.round(input.amount),
      email: input.email,
      urlConfirmation: input.urlConfirmation,
      urlReturn: input.urlReturn,
    },
    'POST'
  )
  if (!data?.url || !data?.token) throw new Error('Flow no devolvió la URL de pago')
  return {
    token: data.token,
    redirectUrl: `${data.url}?token=${data.token}`,
    flowOrder: data.flowOrder,
  }
}

export interface FlowStatus {
  /** 1 pendiente · 2 pagado · 3 rechazado · 4 anulado */
  status: number
  commerceOrder: string
  flowOrder: string
  amount: number
  raw: Record<string, unknown>
}

export async function getFlowPaymentStatus(token: string): Promise<FlowStatus> {
  const data = await flowRequest<Record<string, unknown>>(
    '/payment/getStatus',
    { token },
    'GET'
  )
  return {
    status: Number(data.status ?? 0),
    commerceOrder: String(data.commerceOrder ?? ''),
    flowOrder: String(data.flowOrder ?? ''),
    amount: Number(data.amount ?? 0),
    raw: data,
  }
}

export async function flowEnabled(): Promise<boolean> {
  const cfg = await getFlowConfig()
  return cfg.enabled
}

/**
 * Comprueba las credenciales configuradas. Flow no tiene endpoint de ping: se
 * consulta un token inexistente. Si la firma es inválida el error lo dice; si
 * las credenciales son correctas el error es "token no existe".
 */
export async function testFlowCredentials(): Promise<{ ok: boolean; message: string }> {
  const cfg = await getFlowConfig()
  if (!cfg.enabled) return { ok: false, message: 'Faltan credenciales de Flow' }
  try {
    await getFlowPaymentStatus('test-credentials')
    return { ok: true, message: 'Credenciales válidas' }
  } catch (err) {
    const message = (err as Error).message || ''
    if (/firma|signature/i.test(message)) {
      return { ok: false, message: `Firma rechazada: revisa el secret key (${message})` }
    }
    if (/token|no existe|not found|orden/i.test(message)) {
      return { ok: true, message: `Credenciales aceptadas (${message})` }
    }
    return { ok: false, message }
  }
}
