// =====================================================
// Configuración de Flow (pasarela chilena de pagos).
// Las credenciales se guardan encriptadas en app_config; el env queda como
// fallback (FLOW_API_KEY / FLOW_SECRET_KEY / FLOW_ENV).
// =====================================================

import { prisma } from '@/lib/prisma'
import { decrypt, isEncrypted } from '@/lib/encryption'

export type FlowEnv = 'sandbox' | 'production'

export interface FlowConfig {
  apiKey: string
  secretKey: string
  env: FlowEnv
  enabled: boolean
  source: 'db' | 'env' | null
}

const CACHE_TTL_MS = 60_000
let cache: { value: FlowConfig; at: number } | null = null

function clean(value: string | null | undefined): string {
  return (value || '').trim()
}

function secretFromDb(enc: string | null): string | null {
  if (!enc) return null
  try {
    return isEncrypted(enc) ? decrypt(enc) : enc
  } catch {
    return null
  }
}

export function normalizeFlowEnv(value: string | null | undefined): FlowEnv {
  return clean(value).toLowerCase() === 'production' ? 'production' : 'sandbox'
}

export function invalidateFlowConfig(): void {
  cache = null
}

export async function getFlowConfig(): Promise<FlowConfig> {
  if (cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.value

  const envKey = clean(process.env.FLOW_API_KEY)
  const envSecret = clean(process.env.FLOW_SECRET_KEY)
  const env = normalizeFlowEnv(process.env.FLOW_ENV)

  let value: FlowConfig = {
    apiKey: envKey,
    secretKey: envSecret,
    env,
    enabled: Boolean(envKey && envSecret),
    source: envKey && envSecret ? 'env' : null,
  }

  try {
    const cfg = await prisma.appConfig.findFirst({
      select: { flowApiKeyEnc: true, flowSecretKeyEnc: true, flowEnv: true },
    })
    const dbKey = secretFromDb(cfg?.flowApiKeyEnc ?? null)
    const dbSecret = secretFromDb(cfg?.flowSecretKeyEnc ?? null)
    if (dbKey && dbSecret) {
      value = {
        apiKey: dbKey,
        secretKey: dbSecret,
        env: normalizeFlowEnv(cfg?.flowEnv),
        enabled: true,
        source: 'db',
      }
    }
  } catch {
    // DB no disponible: usar env
  }

  cache = { value, at: Date.now() }
  return value
}
