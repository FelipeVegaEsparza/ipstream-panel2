'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { Card, CardContent } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { showToast } from '@/components/ui/toast'
import {
  Plus, Trash2, Pencil, RefreshCw, Radio, MonitorPlay, Wifi, WifiOff, Rocket,
  Loader2, RotateCw, KeyRound, ChevronDown, ChevronUp, Server, Network, Database, ShieldCheck, Music, Clapperboard, Mic,
  AlertTriangle,
} from 'lucide-react'
import { ServerFormModal, EditableServer } from './ServerFormModal'
import { ProvisionNodeModal } from './ProvisionNodeModal'
import { formatDate } from '@/lib/billing-format'
import { useDashboardI18n } from '@/components/providers/DashboardI18nProvider'

interface ServerRow {
  id: string
  name: string
  type: string
  baseUrl: string
  publicHostname: string
  publicUrl: string | null
  isActive: boolean
  isHealthy: boolean
  lastHealthAt: string | null
  sshHost: string | null
  sshUser: string | null
  provisionStatus: string
  provisionStep: string | null
  provisionError: string | null
  provisionLog: string[] | null
  provisionedAt: string | null
  _count: { radioStreams: number; videoStreams: number }
}

interface HealthInfo {
  online: boolean
  affectedClients: number
  agentBuild: string | null
  buildOutdated: boolean
}

const TYPE_ICON: Record<string, typeof Radio> = { radio: Radio, tv: MonitorPlay, both: Server }

export function StreamingServersManager() {
  const { t } = useDashboardI18n()
  const [servers, setServers] = useState<ServerRow[]>([])
  const [health, setHealth] = useState<Record<string, HealthInfo>>({})
  const [panelBuild, setPanelBuild] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [editing, setEditing] = useState<EditableServer | null>(null)
  const [showProvision, setShowProvision] = useState(false)
  const [showLog, setShowLog] = useState<Record<string, boolean>>({})
  const mountedRef = useRef(true)

  const typeLabel = (type: string) =>
    type === 'radio'
      ? t('admin.servers.typeRadio')
      : type === 'tv'
      ? t('admin.servers.typeTv')
      : t('admin.servers.typeBoth')

  const provisioningActive = servers.some((s) => s.provisionStatus === 'provisioning' || s.provisionStatus === 'updating')

  const load = useCallback(async () => {
    try {
      const [listRes, healthRes] = await Promise.all([
        fetch('/api/admin/servers', { cache: 'no-store' }),
        fetch('/api/admin/servers/health', { cache: 'no-store' }),
      ])
      if (listRes.ok) {
        const data = await listRes.json()
        setServers(data.servers || [])
      }
      if (healthRes.ok) {
        const hdata = await healthRes.json()
        const map: Record<string, HealthInfo> = {}
        for (const s of hdata.servers || []) {
          map[s.server.id] = {
            online: s.online,
            affectedClients: s.affectedClients,
            agentBuild: s.agentBuild ?? null,
            buildOutdated: Boolean(s.buildOutdated),
          }
        }
        setHealth(map)
        setPanelBuild(hdata.panelBuild ?? null)
      }
    } catch (err) {
      console.error('[servers] load error', err)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  // Refresco periódico del estado real: evita que un nodo quede marcado
  // offline si la primera consulta coincidió con un reinicio/actualización.
  useEffect(() => {
    const id = setInterval(() => {
      if (mountedRef.current) load()
    }, 30000)
    return () => clearInterval(id)
  }, [load])

  useEffect(() => {
    return () => {
      mountedRef.current = false
    }
  }, [])

  // Polling cada 3s mientras haya un provisioning en curso
  useEffect(() => {
    if (!provisioningActive) return
    const id = setInterval(() => {
      if (mountedRef.current) load()
    }, 3000)
    return () => clearInterval(id)
  }, [provisioningActive, load])

  const openCreate = () => {
    setEditing(null)
    setShowForm(true)
  }

  const openEdit = (server: ServerRow) => {
    setEditing({ id: server.id, name: server.name, type: server.type, baseUrl: server.baseUrl, publicHostname: server.publicHostname, publicUrl: server.publicUrl })
    setShowForm(true)
  }

  const retryProvision = async (server: ServerRow) => {
    if (!confirm(t('admin.servers.retryConfirm', { name: server.name }))) return
    try {
      const res = await fetch(`/api/admin/servers/${server.id}/provision/retry`, { method: 'POST' })
      if (res.ok) {
        showToast({ type: 'success', title: t('admin.servers.retryStarted') })
        await load()
      } else {
        const d = await res.json().catch(() => ({}))
        showToast({ type: 'error', title: d?.message || t('admin.servers.retryError') })
      }
    } catch {
      showToast({ type: 'error', title: t('admin.servers.retryError') })
    }
  }

  const updateNode = async (server: ServerRow) => {
    if (!confirm(t('admin.servers.updateConfirm', { name: server.name }))) return
    try {
      const res = await fetch(`/api/admin/servers/${server.id}/update`, { method: 'POST' })
      const d = await res.json().catch(() => ({}))
      if (res.ok) {
        showToast({ type: 'success', title: t('admin.servers.updateStarted') })
        await load()
      } else {
        showToast({ type: 'error', title: d?.message || t('admin.servers.updateError') })
      }
    } catch {
      showToast({ type: 'error', title: t('admin.servers.updateError') })
    }
  }

  const revokeSsh = async (server: ServerRow) => {
    if (!confirm(t('admin.servers.revokeConfirm', { name: server.name }))) return
    try {
      const res = await fetch(`/api/admin/servers/${server.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revokeSsh: true }),
      })
      if (res.ok) {
        showToast({ type: 'success', title: t('admin.servers.revoked') })
        await load()
      } else {
        showToast({ type: 'error', title: t('admin.servers.revokeError') })
      }
    } catch {
      showToast({ type: 'error', title: t('admin.servers.revokeErrorGeneric') })
    }
  }

  const handleDelete = async (server: ServerRow) => {
    if (!confirm(t('admin.servers.deleteConfirm', { name: server.name }))) return
    try {
      const res = await fetch(`/api/admin/servers/${server.id}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (res.ok) {
        showToast({ type: 'success', title: t('admin.servers.deleted') })
        await load()
      } else {
        showToast({ type: 'error', title: data?.message || t('admin.servers.deleteError') })
      }
    } catch {
      showToast({ type: 'error', title: t('admin.servers.deleteErrorGeneric') })
    }
  }

  const StatusDot = ({ online, inactive }: { online: boolean; inactive?: boolean }) => (
    inactive ? (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <span className="h-2 w-2 rounded-full bg-muted-foreground" /> {t('admin.servers.inactive')}
      </span>
    ) : online ? (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-green-400">
        <span className="h-2 w-2 rounded-full bg-green-400 animate-pulse" /> {t('admin.servers.online')}
      </span>
    ) : (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-red-400">
        <span className="h-2 w-2 rounded-full bg-red-400" /> {t('admin.servers.offline')}
      </span>
    )
  )

  return (
    <div className="space-y-6">
      {/* Header actions */}
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" size="sm" onClick={load}>
          <RefreshCw className="h-4 w-4 mr-1" /> {t('admin.servers.refresh')}
        </Button>
        <Button size="sm" onClick={openCreate}>
          <Plus className="h-4 w-4 mr-1" /> {t('admin.servers.add')}
        </Button>
        <Button size="sm" className="bg-purple-600 hover:bg-purple-700 text-white" onClick={() => setShowProvision(true)}>
          <Rocket className="h-4 w-4 mr-1" /> {t('admin.servers.provision')}
        </Button>
        {provisioningActive && (
          <span className="inline-flex items-center gap-2 text-sm text-brand">
            <Loader2 className="h-4 w-4 animate-spin" /> {t('admin.servers.provisioning')}
          </span>
        )}
      </div>

      {/* Guía de puertos y firewall */}
      <Card className="border-brand/20 bg-brand/5">
        <CardContent className="p-5 space-y-3">
          <div className="flex items-center gap-2">
            <Network className="h-5 w-5 text-brand" />
            <h3 className="font-semibold text-foreground">{t('admin.servers.portsTitle')}</h3>
            <span className="text-xs text-muted-foreground font-normal">{t('admin.servers.portsSubtitle')}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
            <div className="rounded-lg bg-card/70 border border-border p-4 space-y-2">
              <p className="font-medium text-brand flex items-center gap-1.5"><Database className="h-4 w-4" /> {t('admin.servers.centralVps')}</p>
              <ul className="space-y-1.5 text-muted-foreground">
                <li className="flex items-start gap-2">
                  <ShieldCheck className="h-4 w-4 mt-0.5 text-green-400 shrink-0" />
                  <span><code className="text-brand">3307</code> — {t('admin.servers.centralMysql')}</span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="h-4 w-4 mt-0.5 text-green-400 shrink-0" />
                  <span>{t('admin.servers.centralSsh')}</span>
                </li>
              </ul>
            </div>
            <div className="rounded-lg bg-card/70 border border-border p-4 space-y-2">
              <p className="font-medium text-purple-300 flex items-center gap-1.5"><Server className="h-4 w-4" /> {t('admin.servers.streamingNode')}</p>
              <ul className="space-y-1.5 text-muted-foreground">
                <li className="flex items-start gap-2">
                  <ShieldCheck className="h-4 w-4 mt-0.5 text-green-400 shrink-0" />
                  <span><code className="text-brand">4000</code> — {t('admin.servers.nodeAgent')}</span>
                </li>
                <li className="flex items-start gap-2">
                  <ShieldCheck className="h-4 w-4 mt-0.5 text-green-400 shrink-0" />
                  <span><code className="text-brand">8000</code> — {t('admin.servers.nodeIcecast')}</span>
                </li>
                <li className="flex items-start gap-2">
                  <Clapperboard className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                  <span><code className="text-brand">1935</code> {t('admin.servers.nodeTv')}</span>
                </li>
                <li className="flex items-start gap-2">
                  <Mic className="h-4 w-4 mt-0.5 text-muted-foreground shrink-0" />
                  <span><code className="text-brand">22340-22350</code> — {t('admin.servers.nodeHarbor')}</span>
                </li>
              </ul>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {t('admin.servers.portsTip')}
          </p>
        </CardContent>
      </Card>

      {loading ? (
        <div className="flex items-center justify-center py-16 text-muted-foreground">
          <Loader2 className="h-5 w-5 mr-2 animate-spin" /> {t('admin.servers.loading')}
        </div>
      ) : servers.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center py-16 text-center">
            <Server className="h-10 w-10 text-muted-foreground mb-3" />
            <p className="text-muted-foreground font-medium">{t('admin.servers.empty')}</p>
            <p className="text-sm text-muted-foreground mt-1 mb-5">
              {t('admin.servers.emptyHint')}
            </p>
            <div className="flex gap-3">
              <Button size="sm" onClick={openCreate}>
                <Plus className="h-4 w-4 mr-1" /> {t('admin.servers.add')}
              </Button>
              <Button size="sm" className="bg-purple-600 hover:bg-purple-700 text-white" onClick={() => setShowProvision(true)}>
                <Rocket className="h-4 w-4 mr-1" /> {t('admin.servers.provision')}
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {servers.map((server) => {
            const h = health[server.id]
            const online = h ? h.online : server.isHealthy
            const isProvisioningNow = server.provisionStatus === 'provisioning'
            const isUpdatingNow = server.provisionStatus === 'updating'
            const isFailed = server.provisionStatus === 'failed'
            const Icon = TYPE_ICON[server.type] || Server
            const logOpen = showLog[server.id]

            return (
              <Card
                key={server.id}
                className={`border ${isProvisioningNow ? 'border-brand/40' : isUpdatingNow ? 'border-amber-500/40' : isFailed ? 'border-red-500/30' : 'border-border'}`}
              >
                <CardContent className="p-5 space-y-4">
                  {/* Header */}
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3">
                      <div className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                        isProvisioningNow ? 'bg-brand/15' : isUpdatingNow ? 'bg-amber-500/15' : isFailed ? 'bg-red-500/15' : 'bg-brand/15'
                      }`}>
                        <Icon className={`h-5 w-5 ${isProvisioningNow ? 'text-brand' : isUpdatingNow ? 'text-amber-400' : isFailed ? 'text-red-400' : 'text-brand'}`} />
                      </div>
                      <div>
                        <p className="font-semibold text-foreground leading-tight">{server.name}</p>
                        <p className="text-xs text-muted-foreground">{typeLabel(server.type)}</p>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      {isProvisioningNow ? (
                        <Badge className="bg-brand/15 text-brand"><Loader2 className="h-3 w-3 mr-1 animate-spin" /> {t('admin.servers.provisioningBadge')}</Badge>
                      ) : isUpdatingNow ? (
                        <Badge className="bg-amber-500/15 text-amber-400"><Loader2 className="h-3 w-3 mr-1 animate-spin" /> {t('admin.servers.updatingBadge')}</Badge>
                      ) : isFailed ? (
                        <Badge className="bg-red-500/15 text-red-400"><RotateCw className="h-3 w-3 mr-1" /> {t('admin.servers.failedBadge')}</Badge>
                      ) : server.provisionStatus === 'done' ? (
                        <Badge className="bg-purple-500/15 text-purple-400"><Rocket className="h-3 w-3 mr-1" /> {t('admin.servers.nodeBadge')}</Badge>
                      ) : null}
                      {!isProvisioningNow && !isUpdatingNow && <StatusDot online={online} inactive={!server.isActive} />}
                      {h?.buildOutdated && !isProvisioningNow && !isUpdatingNow && (
                        <Badge
                          className="bg-amber-500/15 text-amber-400 cursor-help"
                          title={`${t('admin.servers.buildOutdatedHint')} · panel ${panelBuild ?? '?'} / nodo ${h.agentBuild ?? '?'}`}
                        >
                          <AlertTriangle className="h-3 w-3 mr-1" /> {t('admin.servers.buildOutdated')}
                        </Badge>
                      )}
                    </div>
                  </div>

                  {/* Provisioning state */}
                  {isProvisioningNow && (
                    <div className="bg-brand/10 border border-brand/30 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-brand flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin shrink-0" /> {server.provisionStep || t('admin.servers.provisioning')}
                      </p>
                    </div>
                  )}
                  {isUpdatingNow && (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2.5">
                      <p className="text-sm text-amber-300 flex items-center gap-2">
                        <Loader2 className="h-4 w-4 animate-spin shrink-0" /> {server.provisionStep || t('admin.servers.updatingBadge')}
                      </p>
                    </div>
                  )}
                  {isFailed && server.provisionError && (
                    <div className="bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2.5">
                      <p className="text-xs text-red-300">{server.provisionError}</p>
                    </div>
                  )}

                  {/* Details */}
                  <div className="text-xs text-muted-foreground space-y-1.5">
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">{t('admin.servers.agent')}</span>
                      <span className="font-mono text-brand truncate pl-3">{server.baseUrl.replace(/^https?:\/\//, '')}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">{t('admin.servers.publicUrl')}</span>
                      <span className="font-mono text-brand truncate pl-3">{server.publicUrl || server.publicHostname}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">{t('admin.servers.clients')}</span>
                      <span>{t('admin.servers.radioCount', { count: server._count.radioStreams })} · {t('admin.servers.tvCount', { count: server._count.videoStreams })}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-muted-foreground">{t('admin.servers.lastUpdate')}</span>
                      <span>{server.provisionedAt ? formatDate(server.provisionedAt, true) : '—'}</span>
                    </div>
                    {server.sshHost && (
                      <div className="flex items-center justify-between">
                        <span className="text-muted-foreground">SSH</span>
                        <span className="font-mono">{server.sshUser}@{server.sshHost}</span>
                      </div>
                    )}
                    {h && !online && !isProvisioningNow && (
                      <p className="text-red-400 font-medium">{t('admin.servers.affectedClients', { count: h.affectedClients })}</p>
                    )}
                    {!server.isActive && <p className="text-amber-400">{t('admin.servers.inactive')}</p>}
                  </div>

                  {/* Log */}
                  {server.provisionLog && server.provisionLog.length > 0 && (
                    <div>
                      <button
                        onClick={() => setShowLog((p) => ({ ...p, [server.id]: !logOpen }))}
                        className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-1"
                      >
                        {logOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />} {t('admin.servers.provisionLog')}
                      </button>
                      {logOpen && (
                        <pre className="mt-1.5 max-h-48 overflow-auto rounded-lg bg-background border border-border p-2.5 text-[11px] text-muted-foreground font-mono">
                          {server.provisionLog.join('\n')}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* Actions */}
                  <div className="flex flex-wrap gap-2 pt-1 border-t border-border/60">
                    <Button size="sm" variant="outline" disabled={isProvisioningNow || isUpdatingNow} onClick={() => openEdit(server)}>
                      <Pencil className="h-3.5 w-3.5 mr-1" /> {t('admin.servers.edit')}
                    </Button>
                    {isFailed && (
                      <Button size="sm" variant="outline" className="text-brand border-brand/30 hover:bg-brand/10" onClick={() => retryProvision(server)}>
                        <RotateCw className="h-3.5 w-3.5 mr-1" /> {t('admin.servers.retry')}
                      </Button>
                    )}
                    {server.provisionStatus === 'done' && server.sshHost && !isProvisioningNow && !isUpdatingNow && (
                      <Button size="sm" variant="outline" className="text-green-400 border-green-500/30 hover:bg-green-500/10" onClick={() => updateNode(server)}>
                        <RefreshCw className="h-3.5 w-3.5 mr-1" /> {t('admin.servers.updateNode')}
                      </Button>
                    )}
                    {server.sshHost && !isProvisioningNow && !isUpdatingNow && (
                      <Button size="sm" variant="outline" className="text-amber-400 border-amber-500/30 hover:bg-amber-500/10" onClick={() => revokeSsh(server)}>
                        <KeyRound className="h-3.5 w-3.5 mr-1" /> {t('admin.servers.revokeSsh')}
                      </Button>
                    )}
                    <Button size="sm" variant="outline" className="text-red-400 border-red-500/30 hover:bg-red-500/10" disabled={isProvisioningNow || isUpdatingNow} onClick={() => handleDelete(server)}>
                      <Trash2 className="h-3.5 w-3.5 mr-1" /> {t('admin.servers.delete')}
                    </Button>
                  </div>
                </CardContent>
              </Card>
            )
          })}
        </div>
      )}

      {/* Modals */}
      <ServerFormModal
        open={showForm}
        onClose={() => setShowForm(false)}
        onSaved={load}
        editing={editing}
      />
      <ProvisionNodeModal
        open={showProvision}
        onClose={() => setShowProvision(false)}
        onStarted={load}
      />
    </div>
  )
}
