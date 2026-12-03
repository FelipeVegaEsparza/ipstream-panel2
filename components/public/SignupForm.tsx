'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'
import { Check, Radio, MonitorPlay, HardDrive, ArrowRight, CheckCircle2, User, Mail, Lock, ShieldCheck, Clapperboard } from 'lucide-react'
import styles from './SignupForm.module.css'

export interface PlanPriceItem {
  currency: string
  amount: number
}

export interface PublicPlan {
  id: string
  name: string
  description?: string
  price: number
  currency: string
  prices: PlanPriceItem[]
  interval: string
  features: string[]
  maxDjs: number
  services: string
  radioStorageQuotaMB: number | null
  videoStorageQuotaMB: number | null
  imageUrl: string | null
  demoUrl?: string | null
  aiLiveEnabled?: boolean
  aiMonthlyCharacters?: number
}

const WHATSAPP_NUMBER = '56966297436'

function WhatsAppIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className={className} fill="currentColor">
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.29.173-1.414-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z" />
    </svg>
  )
}

const SERVICES_META: Record<string, { label: string; icon: any; chip: string }> = {
  radio: { label: 'Radio', icon: Radio, chip: 'bg-blue-100 text-brand' },
  tv: { label: 'TV', icon: MonitorPlay, chip: 'bg-purple-100 text-purple-700' },
  both: { label: 'Radio + TV', icon: Clapperboard, chip: 'bg-indigo-100 text-brand' },
}

function FixedPlanSummary({ plan }: { plan: PublicPlan }) {
  const meta = SERVICES_META[plan.services] || SERVICES_META.both
  const ServiceIcon = meta.icon
  const defaultCurrency = defaultCurrencyFor(plan)
  const amount = plan.prices?.find((item) => item.currency === defaultCurrency)?.amount ?? plan.price
  const period = plan.interval === 'monthly' ? 'mes' : 'año'
  const formatMoney = (value: number, currency: string) =>
    currency === 'CLP'
      ? `$${Math.round(value).toLocaleString('es-CL')}`
      : `US$${value.toLocaleString('en-US', {
          minimumFractionDigits: Math.round(value * 100) % 100 !== 0 ? 2 : 0,
          maximumFractionDigits: 2,
        })}`
  const price = formatMoney(amount, defaultCurrency)
  const other = plan.prices?.find((item) => item.currency !== defaultCurrency)
  const otherPrice = other ? formatMoney(other.amount, other.currency) : null
  const fmtMB = (mb: number | null) =>
    mb && mb > 0 ? `${mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB'}` : '—'

  return (
    <div data-slot="card" className="rounded-2xl border border-gray-200 bg-white p-6 shadow-sm space-y-4">
      <div className="flex gap-4">
        {plan.imageUrl ? (
          <div data-slot="icon-wrap" className="w-20 h-20 rounded-xl overflow-hidden bg-gray-100 shrink-0">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={plan.imageUrl} alt={plan.name} className="w-full h-full object-cover" />
          </div>
        ) : (
          <div data-slot="icon-wrap" className="w-20 h-20 rounded-xl bg-gray-100 flex items-center justify-center shrink-0">
            <ServiceIcon data-slot="icon" className="h-8 w-8 text-muted-foreground" />
          </div>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <h2 data-slot="heading" className="text-xl font-bold text-gray-900">{plan.name}</h2>
            <span data-slot="chip" className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium ${meta.chip}`}>
              <ServiceIcon className="h-3 w-3" /> {meta.label}
            </span>
          </div>
          <div className="mt-1 flex items-baseline gap-1">
            <span data-slot="summary-price" className="text-2xl font-bold text-gray-900">{price}</span>
            <span data-slot="muted" className="text-sm text-muted-foreground">/{period}</span>
          </div>
          {otherPrice && (
            <p data-slot="summary-alt-price" className="text-xs text-muted-foreground">
              También {otherPrice}/{period}
            </p>
          )}
        </div>
      </div>
      <div data-slot="muted" className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {plan.services !== 'tv' && (
          <span className="inline-flex items-center gap-1">
            <HardDrive data-slot="icon" className="h-3 w-3 text-brand" /> Radio: {fmtMB(plan.radioStorageQuotaMB)}
          </span>
        )}
        {plan.services !== 'radio' && (
          <span className="inline-flex items-center gap-1">
            <HardDrive data-slot="icon" className="h-3 w-3 text-purple-500" /> TV: {fmtMB(plan.videoStorageQuotaMB)}
          </span>
        )}
      </div>
    </div>
  )
}

/** Moneda por defecto de un plan: USD (mercado internacional) si existe. */
function defaultCurrencyFor(plan?: PublicPlan | null): string {
  if (!plan) return 'CLP'
  const codes = plan.prices?.map((x) => x.currency) ?? []
  if (codes.includes('USD')) return 'USD'
  return plan.prices?.[0]?.currency || plan.currency || 'CLP'
}

export function SignupForm({ plans, preselect, fixedPlanId, referralCode, theme = 'light' }: { plans: PublicPlan[]; preselect?: string; fixedPlanId?: string; referralCode?: string; theme?: 'light' | 'dark' }) {
  const darkClass = theme === 'dark' ? styles.dark : ''
  const isFixed = Boolean(fixedPlanId)
  const fixedPlan = fixedPlanId ? plans.find((p) => p.id === fixedPlanId) || null : null
  const initial = fixedPlanId
    ? fixedPlan?.id || fixedPlanId
    : plans.find((p) => p.name === preselect || p.id === preselect)?.id || plans[0]?.id || ''
  const [planId, setPlanId] = useState<string>(initial)
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [acceptLegal, setAcceptLegal] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState(false)
  const [referralNotice, setReferralNotice] = useState<string | null>(null)
  const [radioName, setRadioName] = useState('')
  const [slugStatus, setSlugStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'reserved' | 'invalid' | 'unconfigured'>('idle')
  const [siteHost, setSiteHost] = useState('')
  const [currency, setCurrency] = useState<string>(() =>
    defaultCurrencyFor(plans.find((p) => p.id === initial) || plans[0] || null)
  )

  // Chequeo de disponibilidad del subdominio (debounce).
  useEffect(() => {
    const n = radioName.trim()
    if (!n) {
      setSlugStatus('idle')
      setSiteHost('')
      return
    }
    setSlugStatus('checking')
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/public/check-subdomain?name=${encodeURIComponent(n)}`)
        const d = await res.json().catch(() => ({}))
        if (d?.hostname) setSiteHost(d.hostname)
        if (d?.available) setSlugStatus('available')
        else setSlugStatus(
          d?.reason === 'reserved' ? 'reserved'
            : d?.reason === 'unconfigured' ? 'unconfigured'
              : d?.reason === 'invalid' || d?.reason === 'short' || d?.reason === 'empty' ? 'invalid'
                : 'taken'
        )
      } catch {
        setSlugStatus('idle')
      }
    }, 400)
    return () => clearTimeout(timer)
  }, [radioName])

  const selected = plans.find((p) => p.id === planId) || null
  const whatsAppHref = `https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(
    selected
      ? `hola, estoy interesado en contratar el plan "${selected.name}"`
      : 'hola, estoy interesado en contratar un plan'
  )}`

  // Moneda por defecto del plan elegido (USD para el mercado internacional).
  useEffect(() => {
    const p = plans.find((x) => x.id === planId)
    setCurrency(defaultCurrencyFor(p))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [planId])

  const priceOf = (p: PublicPlan, cur: string | null | undefined) =>
    p.prices?.find((x) => x.currency === cur)?.amount ?? p.price

  const formatAmount = (amount: number, cur: string) =>
    cur === 'CLP'
      ? `$${Math.round(amount).toLocaleString('es-CL')}`
      : `US$${amount.toLocaleString('en-US', {
          minimumFractionDigits: Math.round(amount * 100) % 100 !== 0 ? 2 : 0,
          maximumFractionDigits: 2,
        })}`

  const formatPrice = (p: PublicPlan) => {
    const cur = currency || defaultCurrencyFor(p)
    return formatAmount(priceOf(p, cur), cur)
  }
  const fmtMB = (mb: number | null) =>
    mb && mb > 0 ? `${mb >= 1024 ? (mb / 1024).toFixed(1) + ' GB' : mb + ' MB'}` : '—'

  const popularId = (() => {
    const sorted = [...plans].sort((a, b) => a.price - b.price)
    if (sorted.length <= 1) return null
    return sorted[Math.floor((sorted.length - 1) / 2)].id
  })()

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!planId) {
      setError('Elige un plan')
      return
    }
    if (!radioName.trim()) {
      setError('Ingresa el nombre de la radio')
      return
    }
    if (slugStatus === 'taken') {
      setError('Ese nombre de radio ya está en uso. Elige otro.')
      return
    }
    if (slugStatus === 'reserved') {
      setError('Ese nombre de radio está reservado. Elige otro.')
      return
    }
    if (!acceptLegal) {
      setError('Debes aceptar los términos, la privacidad y la responsabilidad de contenido.')
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await fetch('/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password, planId, radioName, currency, acceptLegal, referralCode: referralCode?.trim() || undefined }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(data?.details?.[0]?.message || data?.error || 'Error al registrarte. Intentá de nuevo.')
        return
      }
      if (referralCode?.trim()) {
        setReferralNotice(
          data?.referralApplied
            ? 'Tu invitación de referido fue aplicada.'
            : 'El código de referido no fue aplicado porque no es válido o el referente no está activo.'
        )
      }
      setDone(true)
    } catch {
      setError('Error al registrarte. Intentá de nuevo.')
    } finally {
      setLoading(false)
    }
  }

  if (done) {
    return (
      <div className={`max-w-md mx-auto text-center space-y-5 py-12 ${darkClass}`}>
        <div data-slot="done-icon" className="mx-auto w-16 h-16 rounded-full bg-green-100 flex items-center justify-center">
          <CheckCircle2 className="h-8 w-8 text-green-600" />
        </div>
        <h2 data-slot="heading" className="text-2xl font-bold text-gray-900">¡Recibimos tu solicitud!</h2>
        <p data-slot="sub" className="text-muted-foreground">
          Te enviamos un correo de confirmación. Estamos configurando tu cuenta y te avisaremos cuando esté activa para que puedas ingresar.
        </p>
        {referralNotice && (
          <p data-slot="referral-notice" className="text-sm font-medium text-brand">
            {referralNotice}
          </p>
        )}
        {selected && (
          <div data-slot="summary" className="rounded-xl border border-gray-200 bg-white px-4 py-3 text-sm text-gray-700 shadow-sm">
            Plan solicitado <span data-slot="accent" className="font-semibold text-brand">{selected.name}</span> · {formatPrice(selected)}/{selected.interval === 'monthly' ? 'mes' : 'año'}
          </div>
        )}
        <a
          data-slot="submit"
          href="https://casterfly.com"
          className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-brand hover:bg-brand text-white font-medium shadow-lg shadow-blue-600/20 transition-all"
        >
          Volver al sitio <ArrowRight className="h-4 w-4" />
        </a>
      </div>
    )
  }

  return (
    <div className={`${isFixed ? 'max-w-md mx-auto space-y-6' : 'grid grid-cols-1 lg:grid-cols-2 gap-10 items-start'} ${darkClass}`}>
      {/* ===== PLANES ===== */}
      {isFixed ? (
        fixedPlan ? <FixedPlanSummary plan={fixedPlan} /> : null
      ) : (
      <div className="space-y-4">
        <div>
          <h2 className="text-2xl font-bold text-gray-900">Elige tu plan</h2>
          <p className="text-muted-foreground mt-1">Precios simples, sin permanencia. Cambia de plan cuando quieras.</p>
        </div>

        {plans.length === 0 ? (
          <p className="text-muted-foreground text-sm">Los planes estarán disponibles próximamente.</p>
        ) : (
          plans.map((p) => {
            const isSelected = planId === p.id
            const isPopular = p.id === popularId
            const meta = SERVICES_META[p.services] || SERVICES_META.both
            const ServiceIcon = meta.icon
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setPlanId(p.id)}
                className={`w-full text-left flex gap-5 rounded-2xl border p-5 transition-all ${
                  isSelected
                    ? 'border-brand ring-2 ring-blue-600/20 bg-blue-50/40 shadow-md'
                    : 'border-gray-200 bg-white shadow-sm hover:shadow-md hover:border-gray-300'
                }`}
              >
                {p.imageUrl ? (
                  <div className="w-24 h-24 rounded-xl overflow-hidden bg-gray-100 shrink-0">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.imageUrl} alt={p.name} className="w-full h-full object-cover" />
                  </div>
                ) : (
                  <div className="w-24 h-24 rounded-xl bg-gray-100 flex items-center justify-center shrink-0">
                    <ServiceIcon className="h-9 w-9 text-muted-foreground" />
                  </div>
                )}

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-semibold text-gray-900">{p.name}</span>
                    {isPopular && (
                      <span className="text-[10px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full bg-amber-100 text-amber-700">
                        Más popular
                      </span>
                    )}
                    <span className={`inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full font-medium ${meta.chip}`}>
                      <ServiceIcon className="h-3 w-3" /> {meta.label}
                    </span>
                  </div>

                  <div className="mt-1.5 flex items-baseline gap-1">
                    <span className="text-2xl font-bold text-gray-900">{formatPrice(p)}</span>
                    <span className="text-sm text-muted-foreground">/{p.interval === 'monthly' ? 'mes' : 'año'}</span>
                  </div>

                  <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    {p.services !== 'tv' && (
                      <span className="inline-flex items-center gap-1">
                        <HardDrive className="h-3 w-3 text-brand" /> Radio: {fmtMB(p.radioStorageQuotaMB)}
                      </span>
                    )}
                    {p.services !== 'radio' && (
                      <span className="inline-flex items-center gap-1">
                        <HardDrive className="h-3 w-3 text-purple-500" /> TV: {fmtMB(p.videoStorageQuotaMB)}
                      </span>
                    )}
                  </div>

                  {p.features.length > 0 && (
                    <ul className="mt-2.5 space-y-1">
                      {p.features.slice(0, 4).map((f, i) => (
                        <li key={i} className="flex items-start gap-1.5 text-sm text-muted-foreground">
                          <Check className="h-4 w-4 text-brand mt-0.5 shrink-0" />
                          <span>{f}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                <div className="shrink-0 self-center">
                  <div className={`w-5 h-5 rounded-full border-2 flex items-center justify-center ${isSelected ? 'border-brand' : 'border-gray-300'}`}>
                    {isSelected && <div className="w-2.5 h-2.5 rounded-full bg-brand" />}
                  </div>
                </div>
              </button>
            )
          })
        )}
      </div>
      )}

      {/* ===== FORMULARIO ===== */}
      <div className={isFixed ? '' : 'lg:sticky lg:top-8'}>
        <form data-slot="card" onSubmit={submit} className="rounded-2xl border border-gray-200 bg-white p-7 shadow-lg space-y-5">
          <div>
            <h3 data-slot="heading" className="text-xl font-bold text-gray-900">Crea tu cuenta</h3>
            {selected ? (
              <p data-slot="sub" className="mt-1 text-sm text-muted-foreground">
                Plan <span data-slot="accent" className="text-brand font-medium">{selected.name}</span> · {formatPrice(selected)}/{selected.interval === 'monthly' ? 'mes' : 'año'}
              </p>
            ) : (
              <p data-slot="sub" className="mt-1 text-sm text-muted-foreground">Completa tus datos para comenzar</p>
            )}
          </div>

          {selected && selected.prices && selected.prices.length > 1 && (
            <div data-slot="currency" className="space-y-2">
              <span data-slot="currency-label" className="block text-xs font-medium text-gray-700">
                Moneda
              </span>
              <div className="grid grid-cols-2 gap-2">
                {selected.prices.map((pr) => {
                  const active = currency === pr.currency
                  const region =
                    pr.currency === 'CLP'
                      ? 'Chile'
                      : pr.currency === 'USD'
                      ? 'Internacional'
                      : pr.currency
                  return (
                    <button
                      key={pr.currency}
                      type="button"
                      onClick={() => setCurrency(pr.currency)}
                      aria-pressed={active}
                      data-slot="currency-option"
                      data-active={active ? 'true' : 'false'}
                      className={`rounded-xl border px-3 py-2.5 text-left transition-colors ${
                        active
                          ? 'border-brand bg-brand/5'
                          : 'border-gray-300 bg-gray-50 hover:border-brand/60'
                      }`}
                    >
                      <span
                        data-slot="currency-region"
                        className={`block text-sm font-semibold ${active ? 'text-brand' : 'text-gray-900'}`}
                      >
                        {region}
                      </span>
                      <span data-slot="currency-amount" className="block text-xs text-muted-foreground">
                        {pr.currency} · {formatAmount(pr.amount, pr.currency)}
                      </span>
                    </button>
                  )
                })}
              </div>
              <p data-slot="currency-note" className="text-xs leading-snug text-muted-foreground">
                El precio en <strong className="font-medium text-gray-700">CLP</strong> es para Chile y en{' '}
                <strong className="font-medium text-gray-700">USD</strong> para el resto del mundo.
              </p>
            </div>
          )}

          <div className="space-y-3">
            <div className="relative">
              <User data-slot="icon" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                data-slot="input"
                className="w-full rounded-xl bg-gray-50 border border-gray-300 text-gray-900 pl-9 pr-3 py-2.5 text-sm placeholder-gray-400 focus:border-brand focus:ring-1 focus:ring-brand outline-none transition-colors"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Nombre completo"
                required
              />
            </div>
            <div className="relative">
              <Radio data-slot="icon" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                data-slot="input"
                className="w-full rounded-xl bg-gray-50 border border-gray-300 text-gray-900 pl-9 pr-3 py-2.5 text-sm placeholder-gray-400 focus:border-brand focus:ring-1 focus:ring-brand outline-none transition-colors"
                value={radioName}
                onChange={(e) => setRadioName(e.target.value)}
                placeholder="Nombre de la radio"
                required
              />
            </div>
            {radioName.trim() && (
              <p className="text-xs px-1 -mt-1">
                {slugStatus === 'checking' && <span className="text-muted-foreground">Verificando disponibilidad…</span>}
                {slugStatus === 'available' && (
                  <span className="text-green-600">✓ Disponible: <strong>{siteHost}</strong></span>
                )}
                {slugStatus === 'taken' && <span className="text-red-600">✗ {siteHost || 'Ese nombre'} ya está en uso</span>}
                {slugStatus === 'reserved' && <span className="text-red-600">✗ Ese nombre está reservado</span>}
                {slugStatus === 'invalid' && <span className="text-muted-foreground">Escribe al menos 2 letras</span>}
              </p>
            )}
            <div className="relative">
              <Mail data-slot="icon" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                data-slot="input"
                className="w-full rounded-xl bg-gray-50 border border-gray-300 text-gray-900 pl-9 pr-3 py-2.5 text-sm placeholder-gray-400 focus:border-brand focus:ring-1 focus:ring-brand outline-none transition-colors"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tu@correo.cl"
                required
              />
            </div>
            <div className="relative">
              <Lock data-slot="icon" className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <input
                data-slot="input"
                className="w-full rounded-xl bg-gray-50 border border-gray-300 text-gray-900 pl-9 pr-3 py-2.5 text-sm placeholder-gray-400 focus:border-brand focus:ring-1 focus:ring-brand outline-none transition-colors"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Contraseña (mínimo 6 caracteres)"
                required
                minLength={6}
              />
            </div>
          </div>

          <div data-slot="legal" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2.5 text-[11px] leading-relaxed text-amber-950">
            <strong>CasterFly es una plataforma tecnológica.</strong> No autoriza, licencia, posee ni explota la música o contenido que publicas. Eres el único responsable de contar con los derechos y licencias necesarios.
          </div>

          <label data-slot="legal-check" className="flex items-start gap-2 text-xs leading-relaxed text-gray-700">
            <input
              type="checkbox"
              checked={acceptLegal}
              onChange={(event) => setAcceptLegal(event.target.checked)}
              required
              className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--brand-500)]"
            />
            <span>
              He leído y acepto los{' '}
              <Link href="/legal/terminos" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="text-brand hover:underline">Términos y Condiciones</Link>, la{' '}
              <Link href="/legal/privacidad" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="text-brand hover:underline">Política de Privacidad</Link> y la{' '}
              <Link href="/legal/licencias" target="_blank" rel="noreferrer" onClick={(event) => event.stopPropagation()} className="text-brand hover:underline">Declaración de Licencias y Responsabilidad de Contenido</Link>. Declaro que tengo los derechos para publicar y transmitir todo el contenido.
            </span>
          </label>

          {error && <p data-slot="error" className="text-sm text-red-600 bg-red-50 border border-red-200 rounded-lg px-3 py-2">{error}</p>}

          <button
            data-slot="submit"
            type="submit"
            disabled={loading || plans.length === 0}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl bg-brand hover:bg-brand disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold shadow-lg shadow-blue-600/20 transition-all"
          >
            {loading ? 'Creando cuenta...' : (
              <>
                Crear mi cuenta <ArrowRight className="h-4 w-4" />
              </>
            )}
          </button>

          <div data-slot="whatsapp-block" className="space-y-2">
            <a
              data-slot="whatsapp"
              href={whatsAppHref}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border border-emerald-500/40 bg-emerald-50 text-emerald-900 font-semibold hover:bg-emerald-100 transition-colors"
            >
              <WhatsAppIcon className="h-4 w-4 text-[#25D366]" />
              Contratar por WhatsApp
            </a>
            <p data-slot="whatsapp-note" className="text-center text-xs text-muted-foreground">
              ¿Tienes dudas? Habla con un asesor antes de contratar.
            </p>
          </div>

          <div data-slot="shield" className="flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
            <ShieldCheck className="h-3.5 w-3.5 text-brand" /> Tus datos están protegidos.
          </div>

          <p data-slot="prompt" className="text-center text-sm text-muted-foreground">
            ¿Ya tienes cuenta?{' '}
            <Link data-slot="link" href="/auth/login" className="text-brand hover:text-brand font-medium hover:underline">Inicia sesión</Link>
          </p>
        </form>
      </div>
    </div>
  )
}
