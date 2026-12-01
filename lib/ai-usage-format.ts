export function formatAiNumber(value: number, locale: 'es' | 'en'): string {
  return Math.max(0, Math.round(value)).toLocaleString(
    locale === 'en' ? 'en-US' : 'es-CL'
  )
}

// Caracteres por presentación: medido con los templates reales
// (lib/live-console/presenter.ts → 72,2 caracteres en promedio, 53–88).
// Se usa para mostrar el cupo en algo que el cliente entiende.
export const AI_CHARS_PER_PRESENTATION = 72

export function formatAiPresentations(characters: number, locale: 'es' | 'en' = 'es'): string {
  const count = Math.max(0, Math.round(characters / AI_CHARS_PER_PRESENTATION))
  return `~${formatAiNumber(count, locale)} presentaciones/mes`
}

export function formatAiMusic(seconds: number): string {
  const total = Math.max(0, Math.round(seconds))
  if (total < 60) return `${total} s`
  const minutes = Math.floor(total / 60)
  const rest = total % 60
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`
}

export function formatAiPeriod(period: string, locale: 'es' | 'en'): string {
  try {
    const date = new Date(`${period}-01T00:00:00Z`)
    if (Number.isNaN(date.getTime())) return period
    return date.toLocaleDateString(locale === 'en' ? 'en-US' : 'es-CL', {
      month: 'long',
      year: 'numeric',
      timeZone: 'UTC',
    })
  } catch {
    return period
  }
}
