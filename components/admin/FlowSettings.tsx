'use client'

import { useEffect, useState } from 'react'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { CreditCard, Save, TestTube2, Trash2 } from 'lucide-react'
import { useDashboardI18n } from '@/components/providers/DashboardI18nProvider'

interface FlowConfigResponse {
  flowConfigured?: boolean
  flowKeySource?: 'db' | 'env' | null
  flowEnv?: 'sandbox' | 'production'
}

export function FlowSettings() {
  const { t } = useDashboardI18n()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [configured, setConfigured] = useState(false)
  const [source, setSource] = useState<'db' | 'env' | null>(null)
  const [apiKey, setApiKey] = useState('')
  const [secretKey, setSecretKey] = useState('')
  const [env, setEnv] = useState<'sandbox' | 'production'>('sandbox')
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)

  useEffect(() => {
    fetch('/api/admin/app-config', { cache: 'no-store' })
      .then((r) => r.json())
      .then((d: FlowConfigResponse) => {
        setConfigured(Boolean(d.flowConfigured))
        setSource(d.flowKeySource ?? null)
        setEnv(d.flowEnv === 'production' ? 'production' : 'sandbox')
      })
      .catch(() => undefined)
      .finally(() => setLoading(false))
  }, [])

  const save = async (clear = false) => {
    setSaving(true)
    setFeedback(null)
    try {
      const body: Record<string, unknown> = { flowEnv: env }
      if (clear) {
        body.clearFlowKeys = true
      } else {
        if (apiKey.trim()) body.flowApiKey = apiKey.trim()
        if (secretKey.trim()) body.flowSecretKey = secretKey.trim()
      }
      const res = await fetch('/api/admin/app-config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || t('admin.flow.saveError'))
      setConfigured(Boolean(data.flowConfigured))
      setSource(data.flowKeySource ?? null)
      setApiKey('')
      setSecretKey('')
      setFeedback({ ok: true, text: t('admin.flow.saved') })
    } catch (err) {
      setFeedback({ ok: false, text: (err as Error).message })
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
    setTesting(true)
    setFeedback(null)
    try {
      const res = await fetch('/api/admin/settings/flow-test', { method: 'POST' })
      const data = await res.json().catch(() => ({}))
      setFeedback({ ok: Boolean(data.ok), text: data.message || t('admin.flow.testError') })
    } catch (err) {
      setFeedback({ ok: false, text: (err as Error).message })
    } finally {
      setTesting(false)
    }
  }

  return (
    <Card className="bg-card border-border">
      <CardHeader>
        <CardTitle className="text-foreground flex items-center gap-2">
          <CreditCard className="h-5 w-5" />
          {t('admin.flow.title')}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <p className="text-sm text-muted-foreground">{t('admin.flow.intro')}</p>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span
            className={`px-2 py-0.5 rounded ${configured ? 'bg-green-900 text-green-300' : 'bg-secondary text-muted-foreground'}`}
          >
            {configured ? t('admin.flow.configured') : t('admin.flow.notConfigured')}
          </span>
          {source && (
            <span className="text-muted-foreground">
              {source === 'db' ? t('admin.flow.sourceDb') : t('admin.flow.sourceEnv')}
            </span>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-sm text-muted-foreground mb-1">{t('admin.flow.apiKey')}</label>
            <input
              type="password"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={configured ? '••••••••' : ''}
              autoComplete="off"
              className="w-full bg-secondary border border-border text-foreground rounded-md px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-sm text-muted-foreground mb-1">{t('admin.flow.secretKey')}</label>
            <input
              type="password"
              value={secretKey}
              onChange={(e) => setSecretKey(e.target.value)}
              placeholder={configured ? '••••••••' : ''}
              autoComplete="off"
              className="w-full bg-secondary border border-border text-foreground rounded-md px-3 py-2 text-sm"
            />
          </div>
        </div>

        <div>
          <label className="block text-sm text-muted-foreground mb-1">{t('admin.flow.environment')}</label>
          <select
            value={env}
            onChange={(e) => setEnv(e.target.value === 'production' ? 'production' : 'sandbox')}
            className="w-full md:w-64 bg-secondary border border-border text-foreground rounded-md px-3 py-2 text-sm"
          >
            <option value="sandbox">{t('admin.flow.envSandbox')}</option>
            <option value="production">{t('admin.flow.envProduction')}</option>
          </select>
        </div>

        <p className="text-xs text-muted-foreground">{t('admin.flow.hint')}</p>

        {feedback && (
          <div
            className={`p-3 rounded-lg text-sm border ${
              feedback.ok
                ? 'bg-green-500/10 border-green-500/30 text-green-300'
                : 'bg-red-500/10 border-red-500/30 text-red-300'
            }`}
          >
            {feedback.text}
          </div>
        )}

        <div className="flex flex-wrap gap-3">
          <Button onClick={() => save(false)} disabled={saving || loading} className="bg-brand hover:bg-brand">
            <Save className="h-4 w-4 mr-2" />
            {saving ? t('common.saving') : t('admin.flow.save')}
          </Button>
          <Button onClick={test} disabled={testing || loading || !configured} variant="outline" className="border-border hover:bg-secondary">
            <TestTube2 className="h-4 w-4 mr-2" />
            {testing ? t('admin.flow.testing') : t('admin.flow.test')}
          </Button>
          {source === 'db' && (
            <Button onClick={() => save(true)} disabled={saving} variant="outline" className="border-red-500/40 text-red-300 hover:bg-red-500/10">
              <Trash2 className="h-4 w-4 mr-2" />
              {t('admin.flow.clear')}
            </Button>
          )}
        </div>
      </CardContent>
    </Card>
  )
}
