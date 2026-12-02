# CasterFly Panel — Deploy Guide

> **Único documento para deployar a producción.** Si algo falla, vení acá primero.

## TL;DR (lo que el bot de deploy hace automáticamente)

```bash
git push origin main
# GitHub Actions build + push + deploy en el VPS
# Workflow: .github/workflows/deploy.yml
```

Si todo va bien, el workflow termina con ✓. Si algo falla, **no te asustes** — esta guía te ayuda a recuperarte.

### Gate de calidad (job `verify`)

Antes de construir la imagen, `deploy.yml` corre:

```bash
npm ci --legacy-peer-deps
npx tsc --noEmit          # TypeScript strict
npm test                  # panel (vitest)
cd streaming/agent && npm ci && npm test   # agente (node --test)
```

Si cualquiera falla, **no se construye ni se deploya**: producción sigue con la imagen anterior. Un push a `main` con tests rojos no rompe el sitio, pero tampoco despliega.

### Staging efímero (opcional, manual)

Para probar la misma imagen sin tocar producción:

```bash
# En el VPS, una sola vez:
cd /opt/ipstream-panel && bash deploy/scripts/setup-staging.sh
```

Después, en GitHub → Actions → **Staging (manual)** → *Run workflow* (input `image_tag`, default `latest`). Levanta un stack aislado `ipstream-staging` con DB propia y puertos solo en loopback. Abrir por túnel:

```bash
ssh -L 3001:127.0.0.1:3001 usuario@vps   # → http://localhost:3001
```

Teardown: mismo workflow con `teardown: true` (borra DB y uploads de staging). No toca Caddy ni `*.casterfly.com`.

### Rollback

Las últimas 6 imágenes del panel se conservan (`deploy/scripts/deploy.sh`). Para volver a una anterior:

GitHub → Actions → **Deploy to production** → *Run workflow* con `image_tag=<sha corto>`.

---

## Pre-requisitos del VPS (solo la primera vez)

```bash
ssh usuario@vps

# 1. Clonar el repo
git clone https://github.com/FelipeVegaEsparza/ipstream-panel2.git /opt/ipstream-panel
cd /opt/ipstream-panel

# 2. Crear .env desde el ejemplo
cp .env.example .env

# 3. Generar todos los secrets seguros automáticamente
bash scripts/setup-prod.sh --force
# → crea tokens con openssl rand, actualiza .env, deja backup

# 4. Editar .env para completar variables no-seguras
nano .env
# Editá:
#   PUBLIC_DOMAIN=casterfly.com
#   PANEL_DOMAIN=panel.casterfly.com
#   STREAM_DOMAIN=stream.casterfly.com
#   ADMIN_EMAIL=tu@casterfly.com
#   ADMIN_PASSWORD=...
#   (y otras que setup-prod no genera)

# 5. (Solo la primera vez) Generar migración inicial de Prisma
# Si la DB ya existe, saltá este paso.
# Si es nueva:
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d db
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml exec app npx prisma db push

# 6. Levantar todos los servicios
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d
```

---

## Variables de entorno importantes

| Variable | Qué es | Default seguro |
|---|---|---|
| `NEXTAUTH_SECRET` | JWT para NextAuth | `openssl rand -base64 32` |
| `ENCRYPTION_KEY` | AES-256-GCM (64 chars hex) | `openssl rand -hex 32` |
| `STREAMING_AGENT_TOKEN` | Auth panel ↔ agente | `openssl rand -hex 32` |
| `HARBOR_CALLBACK_SECRET` | Auth liquidsoap ↔ agente (DJ en vivo) | `openssl rand -hex 32` |
| `ICE_*_PASSWORD` | Auth Icecast | `openssl rand -hex 32` |
| `CRON_SECRET` | Auth de cron jobs | `openssl rand -hex 32` |
| `PUBLIC_DOMAIN` | Sitio público (`casterfly.com`) | manual |
| `PANEL_DOMAIN` | Panel (`panel.casterfly.com`) | manual |
| `STREAM_DOMAIN` | Stream de audio (`stream.casterfly.com`) | manual |
| `NEXTAUTH_URL` | URL pública del panel | `https://panel.casterfly.com` |
| `PANEL_PUBLIC_URL` | URL para Server Actions y enlaces | `https://panel.casterfly.com` |
| `PANEL_PUBLIC_HOST` | Host de DB para nodos remotos | `panel.casterfly.com` |
| `CLIENT_SITES_DOMAIN` | Dominio base de sitios de clientes | `casterfly.com` |
| `CLIENT_SITES_TARGET` | Target CNAME de dominios custom | `clientes.casterfly.com` |
| `ICE_PUBLIC_URL` | URL pública de Icecast | `https://stream.casterfly.com` |
| `HARBOR_PUBLIC_HOSTNAME` | Host de harbor para DJs | `stream.casterfly.com` |
| `ADMIN_EMAIL` / `ADMIN_PASSWORD` | Usuario admin inicial | manual |

`scripts/setup-prod.sh --force` regenera automáticamente las primeras6.

### Mapa de hosts

| Host | Servicio |
|---|---|
| `casterfly.com` | Sitio público (contenedor `site`) |
| `www.casterfly.com` | Redirect 301 a `casterfly.com` |
| `panel.casterfly.com` | Panel Next.js + APIs |
| `stream.casterfly.com` | Icecast |
| `*.casterfly.com` | Sitios de clientes (TLS on-demand) |

Durante la transición se mantienen:

- `panelipstream.cl`: páginas con `308` al panel nuevo; `/api/*` proxeado para PWA instaladas.
- `stream.panelipstream.cl`: proxeado a Icecast.
- `*.ipstream.cl`: sitios de clientes existentes (alias).

### Migración de dominios de clientes

Después de actualizar `app_config` y los dominios:

```bash
# Dry-run (no escribe)
docker exec ipstream-app node scripts/migrate-casterfly-domains.js
# Aplicar
docker exec ipstream-app node scripts/migrate-casterfly-domains.js --apply
```

El script es idempotente, crea `label.casterfly.com` como primario, deja
`label.ipstream.cl` como alias y actualiza `BasicData.websiteUrl` y el servidor
principal de streaming. No toca dominios custom ni nodos remotos.

### Nodos remotos

Un cambio de dominio no requiere rebuild del agente, pero sí actualizar su
entorno: `CORS_ALLOWED_ORIGINS` debe incluir `https://panel.casterfly.com` y
`https://panelipstream.cl`, y `DB_HOST`/`MYSQL_HOST` deben apuntar a
`panel.casterfly.com`. Después del deploy, pulsá **"Actualizar nodo"** en cada
nodo remoto o editá su `.env` y reiniciá el agente. No retires
`panelipstream.cl` hasta que todos los nodos y PWA instaladas estén actualizados.

---

## Después de cambiar `ENCRYPTION_KEY`

Si por algún motivo regenerás `ENCRYPTION_KEY`, los passwords en la DB quedan ilegibles para el agente. Rotar:

```bash
docker exec -i ipstream-app node - < scripts/rotate-stream-passwords.js
docker restart ipstream-streaming-agent
```

---

## Diagnóstico rápido

```bash
# Estado de los contenedores
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml ps

# Logs del panel
docker logs ipstream-app --tail 50 -f

# Logs del agente
docker logs ipstream-streaming-agent --tail 50 -f

# Health checks
curl -s http://localhost:3000/api/health
curl -s http://localhost:4000/health

# ¿Icecast ve el stream?
curl -s http://localhost:8000/status-json.xsl | jq '.icestats.source'

# Probar endpoint del agente con auth
TOKEN=$(grep '^STREAMING_AGENT_TOKEN=' .env | cut -d= -f2)
curl -s -H "Authorization: Bearer $TOKEN" \
  http://localhost:4000/api/streams/TU_CLIENT_ID/status | jq .
```

---

## Televisión — puertos RTMP (OBS)

Caddy **no proxya RTMP** (no es HTTP). Para que OBS pueda conectarse hay que abrir puertos TCP directos al host:

| Puerto(s) | Servicio | Uso |
|---|---|---|
| `1935` | SRS | Ingesta del DJ: directa `rtmp://<host>:1935/dj/<stream_key>` y "Conexión Universal" `rtmp://<host>:1935/relay` + stream key (valida el key vía hook). AutoDJ usa `.../live/<stream_key>` |

Verificar desde fuera del VPS:

```bash
nc -zv <host> 1935
```

En el VPS (ufw):

```bash
sudo ufw allow 1935/tcp
```

Notas:
- La "Conexión Universal" entra por el puerto `1935` (app `relay` de SRS) con el mismo stream key de la conexión directa. SRS deniega keys desconocidas, así que **no hace falta abrir puertos extra** (el rango relay 1936–2235 fue eliminado). Si quedó abierto en el firewall del VPS, cerrarlo.
- La URL HLS del espectador cambia según el estado: `/live/<stream_key>.m3u8` con AutoDJ y `/dj/<stream_key>.m3u8` con DJ en vivo. Caddy proxya ambos.

---

## Errores comunes y solución

### ❌ "Stream no inicia" / "File is not readable" (Liquidsoap)

Permisos del directorio de logs o del script `.liq`:

```bash
# Desde el host (los UIDs del contenedor no existen en el host, pero
# world-writable funciona):
chmod -R u+rwX,g+rwX,o+rwX /opt/ipstream-panel/data/scripts
chmod -R u+rwX,g+rwX,o+rwX /opt/ipstream-panel/data/logs/liquidsoap

# Reiniciar agente (regenera scripts)
docker restart ipstream-streaming-agent
```

El `deploy.sh` automatiza esto pero los UIDs a veces no se setean bien.

### ❌ "Health check fail" / agente no responde

1. Verificar que `.env` tenga tokens reales (no `dev-...`):
   ```bash
   bash scripts/setup-prod.sh --check
   ```
2. Si reporta inseguros:
   ```bash
   bash scripts/setup-prod.sh --force
   docker exec -i ipstream-app node - < scripts/rotate-stream-passwords.js
   docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d
   ```

### ❌ Image "not found" en registry

Bug en el workflow. Ver `.github/workflows/deploy.yml`:
- Tags usan `format=short` para SHA corto.
- Si el build no pusheó, el log muestra error.

### ❌ "Failed to find Server Action" / "Missing origin header"

Es un warning que aparece cuando Next.js Server Actions se ejecutan detrás de un proxy (Caddy). El fix está en `next.config.js` con `allowedOrigins`. Verificar que `PANEL_PUBLIC_URL` esté bien en `.env`.

### ❌ "Liquidsoap arrancó pero no se encontró el proceso"

Significa que liquidsoap falló al arrancar. Ver el log del contenedor:

```bash
docker exec ipstream-liquidsoap cat /var/log/liquidsoap/radio_*.log
```

Errores comunes:
- Path del playlist.m3u no existe (`/var/lib/radio/{clientId}/playlist.m3u`).
- El agent no pudo escribir el `.liq` (permisos).
- Sintaxis del `.liq` inválida (verificar que tenga URL literal, no `getenv`).

---

## Agregar nuevos clientes o migrar datos

Crear un cliente desde el admin (o por API), crear `RadioStream`, y la primera vez que hagas Iniciar AutoDJ, el agente genera los scripts. No requiere setup manual.

---

## Cuando algo sale MUY mal

Reset completo del stack:

```bash
ssh usuario@vps
cd /opt/ipstream-panel

# 1. Bajar todo
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml down

# 2. Backup de DB
docker exec ipstream-db mysqldump -uipstream -pipstream_secret ipstream_panel > backup-$(date +%Y%m%d).sql

# 3. Re-deploy con script automatizado
bash scripts/setup-prod.sh --check
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d
```

---

## Nodos de streaming (multi-servidor)

El panel puede gestionar servidores de streaming separados (radio y/o TV) además del VPS principal. El contenido y los clientes se gestionan siempre desde el panel central; cada nodo solo corre el stack de streaming.

### Arquitectura

```
PANEL CENTRAL (app + MySQL)          NODOS (radio/TV)
┌───────────────────────┐           ┌────────────────────────────┐
│  app (Next.js)        │  HTTP     │  agent + icecast           │
│  db (MySQL) ◄─────────┼──────────►│  + liquidsoap (+ srs,      │
│  /admin/servers       │  :4000    │  + video-encoder)          │
└───────────────────────┘           └────────────────────────────┘
```

### Registrar un nodo en el panel

1. En `/admin/servers` → **Agregar servidor**: nombre, tipo (`radio`, `tv` o `ambos`), **URL del agente** (`http://<ip-del-nodo>:4000`) y **hostname público** (el dominio/IP donde escucharán los oyentes/espectadores).
2. El **token del agente** (`STREAMING_AGENT_TOKEN`) debe ser el mismo que tendrá el `.env` del nodo. Se guarda encriptado.
3. El panel hace un health check inicial y muestra el estado.

### Desplegar un nodo

En el VPS del nodo (clonar el repo, igual que el principal):

```bash
ssh usuario@nodo
git clone https://github.com/FelipeVegaEsparza/ipstream-panel2.git /opt/ipstream-node
cd /opt/ipstream-node
cp .env.example .env
nano .env
#   DB_HOST=<ip-del-VPS-principal>      ← MySQL central
#   DB_PORT=3306
#   DB_USER=ipstream  DB_PASSWORD=...  DB_DATABASE=ipstream_panel
#   ENCRYPTION_KEY=<misma que el panel>
#   STREAMING_AGENT_TOKEN=<el que registraste en el panel>
#   ICE_HOSTNAME=<hostname público del nodo>
#   HARBOR_PUBLIC_HOSTNAME=<hostname público del nodo>
#   RTMP_RELAY_PUBLIC_HOST=<hostname público del nodo>

docker compose -f docker-compose.streaming.yml up -d --build
```

### Firewall / seguridad

- El agente escucha en `:4000`. **Acotar por firewall** el acceso a la IP del VPS del panel (o usar WireGuard/VPN).
- La MySQL central debe aceptar conexiones del nodo: acotar el bind de MySQL a las IPs de los nodos (y opcionalmente WireGuard).
- Cada nodo expone sus propios puertos públicos (icecast `:8000`, SRS `:1935`/`:8080`, harbor `:22340+`).

### Asignar y migrar clientes

- Al crear un cliente (admin) se elige el servidor de radio y/o TV.
- La migración es **100% manual**: botón **"Migrar a otro servidor"** en `/admin/streaming/<clientId>` o en el monitor. El panel copia la biblioteca, cambia la asignación, arranca en el destino y detiene el origen.
- El panel **nunca** migra automáticamente. Si un servidor cae, `/admin/monitor` lo marca con una alerta y muestra cuántos clientes afecta; el admin decide migrarlos.

> Nota: para migrar un cliente el servidor **origen** debe estar alcanzable (sus archivos se copian desde ahí). Si el origen está caído no se puede migrar sin perder contenido.

### Provisioning automático de nodos (desde el panel)

En `/admin/servers` → **Provisionar nodo (SSH)** el panel hace TODO por sí solo, sin tocar la terminal del nodo:

1. Completar: nombre, tipo, hostname público (oyentes), **host SSH (IP)**, puerto, usuario y **clave privada** (o password).
2. El panel **guarda la clave encriptada** (ENCRYPTION_KEY), genera un token de agente nuevo y un `.env` para el nodo (apunta la DB central, usa la misma ENCRYPTION_KEY).
3. El panel se conecta por SSH y ejecuta el provisioning:
   - Instala Docker si falta
   - Descarga el código desde GitHub y lo sube al nodo (SFTP)
   - Escribe `/opt/ipstream-node/.env`
   - `docker compose -f docker-compose.streaming.yml up -d --build`
   - Espera a que el agente responda en `/health`
4. Al terminar, el nodo queda registrado y "En línea". Si falla, se puede **Reintentar** y ver el log paso a paso.

Consideraciones:
- **Firewall / red** (ver también la tarjeta "Puertos y firewall" en `/admin/servers`):
  - **VPS central**: abrir MySQL (`3307`) **a la IP del nodo** (el agente del nodo lee/escribe la DB central). El panel ya sale por SSH `22` a los nodos.
  - **Nodo**: abrir `4000` **solo a la IP del panel** (control); `8000` Icecast (oyentes de radio, público); `1935`+`8080` RTMP/HLS (solo si es TV); `22340-22350` harbor (solo si es radio, DJs en vivo).
  - Opcional: WireGuard/VPN para el tráfico privado (panel ↔ nodo ↔ MySQL).
- Tras el provisioning podés **"Quitar SSH"** desde el panel para borrar la clave almacenada.
- El DNS del hostname público del nodo debe apuntar al IP del nodo (oyentes).

---

## Correo transaccional (Resend)

El panel envía correos a los clientes (boletas, avisos, soporte) vía **Resend**. Para activarlo:

1. Creá una cuenta en [resend.com](https://resend.com) y agregá la **API Key** en `.env`:
   ```
   RESEND_API_KEY=re_...
   RESEND_FROM_EMAIL=no-reply@casterfly.com
   RESEND_WEBHOOK_SECRET=<openssl rand -hex 32>
   ```
2. **Verificá el dominio** en Resend (`casterfly.com`): agregá los registros **DKIM/SPF** que te muestra Resend en tu DNS y pulsá "Verify". El `RESEND_FROM_EMAIL` debe usar un dominio verificado (si no, los correos no salen o caen en spam).
3. **Webhook de rastreo** (entregado/abierto/clic): en Resend → *Webhooks* → crear webhook apuntando a:
   ```
   https://panel.casterfly.com/api/webhooks/resend
   ```
   y pegar el secreto en `RESEND_WEBHOOK_SECRET`. Resend firma los payloads (Svix) y el panel los valida.
4. **Plantillas**: se siembran solas al arrancar (`boleta`, `soporte`, `aviso`) y se editan desde `/admin/comunicaciones` → Plantillas.
5. **Límites**: el plan gratuito incluye 3.000 emails/mes. Los envíos masivos van secuenciales con throttle.

> Sin `RESEND_API_KEY` el panel funciona igual (no envía correos) y cada intento queda registrado como `skipped` en el historial.

---

## Próximas mejoras pendientes (no críticas)

- Tests automatizados del flujo de streaming.
- Logs centralizados.
- Monitoreo con Prometheus / health checks externos.
- HTTPS automático con Caddy ya implementado.

---

**Dudas**: revisar el workflow `.github/workflows/deploy.yml` y `deploy/scripts/deploy.sh` para entender cada paso.
---

## Tuning de MySQL (producción)

Los valores viven en `deploy/docker-compose.prod.yml` (servicio `db`), no en `SET GLOBAL`:

| Variable | Default | Flag |
| --- | --- | --- |
| `MYSQL_MAX_CONNECTIONS` | `300` | `--max-connections` |
| `MYSQL_BUFFER_POOL_BYTES` | `1073741824` (1 GB) | `--innodb-buffer-pool-size` |

Cambiarlos requiere **recrear el contenedor**:

```bash
cd /opt/ipstream-panel
docker compose -f docker-compose.yml -f deploy/docker-compose.prod.yml up -d db
```

Impacto: ~10–20 s sin base. El panel deja de responder un instante y los agentes
reintentan; **el audio no se corta** (Liquidsoap → Icecast no consulta MySQL para
reproducir). Verificar después:

```bash
docker exec ipstream-db mysql -uroot -p"$MYSQL_ROOT_PASSWORD" \
  -e "SHOW VARIABLES LIKE 'max_connections'; SHOW VARIABLES LIKE 'innodb_buffer_pool_size';"
```
