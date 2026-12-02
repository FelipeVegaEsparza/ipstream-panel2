// =====================================================
// GET /api/admin/backup/mysql — descarga un respaldo de la base
// =====================================================
// Solo ADMIN. Ejecuta el dump dentro del contenedor del panel y lo transmite
// comprimido (gzip) como descarga. No guarda nada en disco: el respaldo
// automático diario lo hace el cron del host (/opt/backups/mysql).

import { NextResponse } from 'next/server'
import { spawn, type ChildProcess } from 'child_process'
import { createGzip } from 'zlib'
import { Readable } from 'stream'
import { getSession } from '@/lib/session'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface DbConfig {
  user: string
  password: string
  host: string
  port: string
  database: string
}

/** Parsea DATABASE_URL (mysql://user:pass@host:port/db?...) */
function dbConfig(): DbConfig | null {
  const raw = process.env.DATABASE_URL || ''
  const match = raw.match(/^mysql:\/\/([^:]+):([^@]*)@([^:/]+)(?::(\d+))?\/([^?]+)/)
  if (!match) return null
  return {
    user: decodeURIComponent(match[1]),
    password: decodeURIComponent(match[2]),
    host: match[3],
    port: match[4] || '3306',
    database: decodeURIComponent(match[5]),
  }
}

/**
 * Arranca el dump probando las dos variantes del binario: MySQL trae
 * `mysqldump` y Debian/Ubuntu (paquete default-mysql-client) trae
 * `mariadb-dump` con un symlink. Devuelve el proceso que arrancó.
 */
async function startDump(args: string[], env: NodeJS.ProcessEnv): Promise<ChildProcess> {
  const candidates = ['mysqldump', 'mariadb-dump']
  for (const bin of candidates) {
    const child = spawn(bin, args, { env })
    const started = await new Promise<boolean>((resolve) => {
      child.once('spawn', () => resolve(true))
      child.once('error', () => resolve(false))
    })
    if (started) return child
  }
  throw new Error('dump_binary_missing')
}

function stamp(): string {
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`
}

export async function GET() {
  const session = await getSession()
  if (!session?.user || session.user.role !== 'ADMIN') {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const cfg = dbConfig()
  if (!cfg) {
    return NextResponse.json({ error: 'db_config_missing' }, { status: 500 })
  }

  // La contraseña va por entorno (MYSQL_PWD), no por argumentos: así no se
  // ve en `ps` dentro del contenedor.
  let dump: ChildProcess
  try {
    dump = await startDump(
      [
        '-h', cfg.host,
        '-P', cfg.port,
        '-u', cfg.user,
        '--single-transaction',
        '--quick',
        '--routines',
        '--databases', cfg.database,
      ],
      { ...process.env, MYSQL_PWD: cfg.password }
    )
  } catch {
    console.error('[admin/backup/mysql] no hay mysqldump ni mariadb-dump en la imagen')
    return NextResponse.json(
      { error: 'dump_binary_missing', message: 'El contenedor no tiene el cliente de MySQL instalado.' },
      { status: 503 }
    )
  }

  let stderr = ''
  dump.stderr?.on('data', (chunk: Buffer) => {
    stderr += chunk.toString()
  })

  const gzip = createGzip()
  dump.stdout?.pipe(gzip)

  dump.on('close', (code) => {
    if (code !== 0) {
      console.error('[admin/backup/mysql] el dump salió con', code, stderr.slice(-400))
      gzip.destroy(new Error(`El respaldo falló (código ${code})`))
    }
  })

  console.info('[admin/backup/mysql] respaldo solicitado por', session.user.email)

  const stream = Readable.toWeb(gzip) as ReadableStream
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/gzip',
      'Content-Disposition': `attachment; filename="ipstream_panel_${stamp()}.sql.gz"`,
      'Cache-Control': 'no-store',
    },
  })
}
