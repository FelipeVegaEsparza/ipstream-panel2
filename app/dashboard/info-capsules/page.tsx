import { InfoCapsulesSelector } from '@/components/dashboard/InfoCapsulesSelector'
import { getEffectiveClient } from '@/lib/getEffectiveClient'
import { getDisabledMenuItems } from '@/lib/menu-permissions'
import { getDashboardLocale } from '@/lib/dashboard-locale-server'
import { dashboardT } from '@/lib/dashboard-i18n'

export const dynamic = 'force-dynamic'

export default async function InfoCapsulesPage() {
  const t = dashboardT(getDashboardLocale())
  const client = await getEffectiveClient()
  if (!client) {
    return <div className="p-6 text-sm text-muted-foreground">{t('plan.notIncluded')}</div>
  }

  // Los planes sin IA ocultan esta sección (sus cápsulas se generan con IA).
  const disabled = await getDisabledMenuItems(client.clientId)
  if (disabled.has('streaming-info-capsules')) {
    return (
      <div className="rounded-container border border-border bg-card p-6">
        <h1 className="text-xl font-semibold text-foreground">Cápsulas informativas</h1>
        <p className="mt-2 text-sm text-muted-foreground">{t('plan.notIncluded')}</p>
      </div>
    )
  }

  return <InfoCapsulesSelector />
}
