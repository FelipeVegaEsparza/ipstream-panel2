import { describe, it, expect } from 'vitest'
import crypto from 'crypto'
import { signFlowParams, isFlowCurrency, FLOW_MIN_AMOUNT } from '@/lib/flow'

describe('Flow: firma de parámetros', () => {
  it('firma la concatenación alfabética de clave+valor con HMAC-SHA256', () => {
    const params = { amount: 29990, apiKey: 'abc', currency: 'CLP' }
    const expected = crypto
      .createHmac('sha256', 'secreto')
      .update('amount29990apiKeyabccurrencyCLP')
      .digest('hex')
    expect(signFlowParams(params, 'secreto')).toBe(expected)
  })

  it('no depende del orden en que se pasan los parámetros', () => {
    const a = signFlowParams({ b: 2, a: 1 }, 'k')
    const b = signFlowParams({ a: 1, b: 2 }, 'k')
    expect(a).toBe(b)
  })

  it('cambia si cambia el secret', () => {
    const params = { a: 1 }
    expect(signFlowParams(params, 'k1')).not.toBe(signFlowParams(params, 'k2'))
  })
})

describe('Flow: moneda y monto mínimo', () => {
  it('solo acepta CLP', () => {
    expect(isFlowCurrency('CLP')).toBe(true)
    expect(isFlowCurrency('clp')).toBe(true)
    expect(isFlowCurrency('USD')).toBe(false)
  })

  it('expone el mínimo de Flow', () => {
    expect(FLOW_MIN_AMOUNT).toBe(350)
  })
})
