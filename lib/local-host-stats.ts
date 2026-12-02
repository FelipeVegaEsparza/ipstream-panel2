// =====================================================
// Stats del host donde corre el panel (sin depender del agente)
// =====================================================
// El monitor mostraba las stats del "servidor por defecto", que es el primer
// servidor ACTIVO por antigüedad. Al desactivar el host del panel ese valor
// pasaba a ser el de un nodo remoto. Este helper lee el propio host desde el
// contenedor (load, memoria y disco no están namespaced en Linux), así la
// tarjeta "Servidor" siempre refleja la máquina del panel.

import os from 'os'
import { statfs } from 'fs/promises'

export interface LocalHostStats {
  loadAvg: { one: number; five: number; fifteen: number }
  cpuCount: number
  memory: { totalMB: number; freeMB: number; usedMB: number; percentUsed: number }
  disk: { totalMB: number; usedMB: number; freeMB: number; percentUsed: number }
  uptime: number
  containers: number | null
}

const MB = 1024 * 1024

export async function getLocalHostStats(): Promise<LocalHostStats> {
  const [one, five, fifteen] = os.loadavg()
  const cpuCount = os.cpus().length || 1

  const totalMB = Math.round(os.totalmem() / MB)
  const freeMB = Math.round(os.freemem() / MB)
  const usedMB = Math.max(0, totalMB - freeMB)

  let disk = { totalMB: 0, usedMB: 0, freeMB: 0, percentUsed: 0 }
  try {
    const st = await statfs('/')
    const total = st.blocks * st.bsize
    const free = st.bavail * st.bsize
    const used = Math.max(0, total - free)
    const totalMBd = Math.round(total / MB)
    disk = {
      totalMB: totalMBd,
      usedMB: Math.round(used / MB),
      freeMB: Math.round(free / MB),
      percentUsed: totalMBd > 0 ? Math.round((used / total) * 100) : 0,
    }
  } catch {
    // sin statfs: se devuelve el disco en cero
  }

  return {
    loadAvg: { one, five, fifteen },
    cpuCount,
    memory: {
      totalMB,
      freeMB,
      usedMB,
      percentUsed: totalMB > 0 ? Math.round((usedMB / totalMB) * 100) : 0,
    },
    disk,
    uptime: Math.round(os.uptime()),
    // Sin acceso al socket de Docker no se pueden contar contenedores.
    containers: null,
  }
}
