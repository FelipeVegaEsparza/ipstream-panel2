// =====================================================
// Origen público del panel
// =====================================================
// Detrás de Caddy el Host que ve Next.js es el del upstream (localhost:3000),
// así que no sirve `request.nextUrl.origin` para construir URLs que el usuario
// final va a abrir (retornos de pasarelas de pago). Se usa NEXTAUTH_URL y, si
// no está, las cabeceras de proxy.

import type { NextRequest } from 'next/server'

export function panelOrigin(request: NextRequest): string {
  const configured = (process.env.NEXTAUTH_URL || '').trim()
  if (configured) {
    try {
      return new URL(configured).origin
    } catch {
      // sigue con las cabeceras
    }
  }

  const forwardedHost = (request.headers.get('x-forwarded-host') || '').split(',')[0].trim()
  const host = forwardedHost || request.headers.get('host') || ''
  const proto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim() ||
    (host.startsWith('localhost') ? 'http' : 'https')

  if (host) return `${proto}://${host}`
  return new URL(request.url).origin
}
