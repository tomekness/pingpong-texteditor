import { Hocuspocus } from '@hocuspocus/server'
import { SQLite } from '@hocuspocus/extension-sqlite'
import { mkdir } from 'fs/promises'
import { createServer } from 'http'
import { createRequire } from 'module'
import * as Y from 'yjs'

const require = createRequire(import.meta.url)

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD
const DATA_DIR = process.env.DATA_DIR || '/data'
const DB_PATH = `${DATA_DIR}/pingpong.sqlite`
const sqlite3 = require('sqlite3')

await mkdir(DATA_DIR, { recursive: true })

// Doc names are the secret part of the document URL — never log them in full.
const short = (name) => `${String(name).slice(0, 4)}…`

// Documents deleted by a user or by expiry, by name → time until which saving is
// blocked. The save that runs when connections close, and kicked clients that
// reconnect at once and sync their copy back, must not bring the content back.
// Has to be longer than Hocuspocus' maxDebounce (10 s). Only a restore lifts it early.
const BLOCK_MS = 15_000
const blockedUntil = new Map()
const blockSaving = (name) => {
  blockedUntil.set(name, Date.now() + BLOCK_MS)
  setTimeout(() => { if (!isBlocked(name)) blockedUntil.delete(name) }, BLOCK_MS + 100)
}
const isBlocked = (name) => blockedUntil.get(name) > Date.now()

// Deleted content must not be recoverable from the database file. SQLite only
// marks deleted rows' pages as free; secure_delete makes it overwrite them with
// zeros. The pragma is per connection, so every connection has to set it.
class SecureSQLite extends SQLite {
  async onConfigure() {
    this.db = new sqlite3.Database(this.configuration.database)
    this.db.serialize(() => {
      this.db.run('PRAGMA secure_delete = ON')
      this.db.run(this.configuration.schema)
    })
  }

  // Skip quietly instead of throwing: Hocuspocus rethrows errors from this hook
  // without catching them, which would take down the server for everyone.
  async onStoreDocument(data) {
    if (isBlocked(data.documentName)) return
    await super.onStoreDocument(data)
  }
}

// Leftovers written before secure_delete was enabled stay in free pages until
// the file is rebuilt. VACUUM once on startup if there are any.
async function purgeFreePages() {
  const db = new sqlite3.Database(DB_PATH)
  try {
    const [{ freelist_count: free }] = await dbAll(db, 'PRAGMA freelist_count')
    if (free > 0) {
      await dbRun(db, 'PRAGMA secure_delete = ON')
      await dbRun(db, 'VACUUM')
      console.log(`[db] vacuumed ${free} free page(s)`)
    }
  } finally {
    db.close()
  }
}
await purgeFreePages()

// ── Hocuspocus WebSocket server ───────────────────────────────────────────────

const server = new Hocuspocus({
  port: 1234,
  quiet: false,

  async onConnect({ documentName }) {
    console.log(`[connect] doc="${short(documentName)}"`)
  },

  async onDisconnect({ documentName }) {
    console.log(`[disconnect] doc="${short(documentName)}"`)
  },

  async onLoadDocument({ documentName, document }) {
    const pingMap = document.getMap('pings')
    pingMap.observe((event) => {
      event.keysChanged.forEach((key) => {
        const ping = pingMap.get(key)
        if (ping?.status === 'pending') {
          console.log(`[ping] doc="${short(documentName)}" id="${key}"`)
          logPing(documentName, key)
          notifyBridge({ documentName, pingId: key, ping })
        }
      })
    })
  },

  async onChange({ documentName }) {
    touchMeta(documentName)
  },

  extensions: [
    new SecureSQLite({ database: DB_PATH }),
  ],
})

async function notifyBridge({ documentName, pingId, ping }) {
  const bridgeUrl = process.env.BRIDGE_URL || 'http://bridge:3002'
  try {
    await fetch(`${bridgeUrl}/ping`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documentName, pingId, ping }),
    })
  } catch (err) {
    console.error('[bridge] Failed to notify bridge:', err.message)
  }
}

server.listen()
console.log(`[server] Hocuspocus running on ws://0.0.0.0:1234`)

// ── HTTP API server (document list / delete) ──────────────────────────────────

const API_PORT = parseInt(process.env.API_PORT || '1235')

function openDb() {
  const db = new sqlite3.Database(DB_PATH, sqlite3.OPEN_READWRITE)
  db.serialize() // run statements in order, so the pragma applies before any query
  db.run('PRAGMA secure_delete = ON')
  return db
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows))
  })
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, (err) => err ? reject(err) : resolve())
  })
}

async function logPing(docName, pingId) {
  const db = openDb()
  try {
    await dbRun(db, `CREATE TABLE IF NOT EXISTS ping_log (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_name TEXT, ping_id TEXT, created_at TEXT DEFAULT (datetime('now')))`)
    await dbRun(db, `INSERT INTO ping_log (doc_name, ping_id) VALUES (?, ?)`, [docName, pingId])
  } catch (err) {
    console.error('[ping_log] Failed:', err.message)
  } finally {
    db.close()
  }
}

let metaTableReady = false
async function touchMeta(name) {
  const db = openDb()
  try {
    if (!metaTableReady) {
      await dbRun(db, `CREATE TABLE IF NOT EXISTS document_meta (name TEXT PRIMARY KEY, updated_at TEXT)`)
      metaTableReady = true
    }
    await dbRun(db, `INSERT INTO document_meta (name, updated_at) VALUES (?, datetime('now'))
      ON CONFLICT(name) DO UPDATE SET updated_at = datetime('now')`, [name])
  } catch (err) {
    console.error('[meta] Failed to update timestamp:', err.message)
  } finally {
    db.close()
  }
}

function extractTitle(data, fallback) {
  try {
    const ydoc = new Y.Doc()
    Y.applyUpdate(ydoc, Buffer.isBuffer(data) ? data : Buffer.from(data))
    const title = ydoc.getMap('meta').get('title')
    ydoc.destroy()
    return title || fallback
  } catch {
    return fallback
  }
}

// Initialize meta table (DB created by SQLite extension on first doc write)
async function initMetaTable() {
  try {
    const db = openDb()
    await dbRun(db, `CREATE TABLE IF NOT EXISTS document_meta (name TEXT PRIMARY KEY, updated_at TEXT)`)
    await dbRun(db, `CREATE TABLE IF NOT EXISTS ping_log (id INTEGER PRIMARY KEY AUTOINCREMENT, doc_name TEXT, ping_id TEXT, created_at TEXT DEFAULT (datetime('now')))`)
    metaTableReady = true
    db.close()
    console.log('[api] tables ready')
    cleanupExpiredDocs()
  } catch (err) {
    console.warn('[api] table init deferred:', err.message)
    setTimeout(initMetaTable, 3000)
  }
}
initMetaTable()

// ── Server-side expiry cleanup ────────────────────────────────────────────────
// Client-side inactivity timer only fires while the tab is open. This loop
// ensures docs are deleted even when all browsers have closed.

async function cleanupExpiredDocs() {
  const db = openDb()
  try {
    const expired = await dbAll(db,
      `SELECT name FROM document_meta WHERE updated_at < datetime('now', '-1 hour')`
    )
    for (const { name } of expired) {
      blockSaving(name)
      const doc = server.documents?.get(name)
      if (doc) {
        try { doc.broadcastStateless(JSON.stringify({ type: 'document-deleted' })) } catch {}
      }
      await dbRun(db, 'DELETE FROM documents WHERE name = ?', [name])
      await dbRun(db, 'DELETE FROM document_meta WHERE name = ?', [name])
      server.closeConnections(name)
      console.log(`[cleanup] deleted expired doc "${short(name)}"`)
    }
    await dbRun(db, `DELETE FROM ping_log WHERE created_at < datetime('now', '-7 days')`)
  } catch (err) {
    console.error('[cleanup] error:', err.message)
  } finally {
    db.close()
  }
}

setInterval(cleanupExpiredDocs, 5 * 60 * 1000)

createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')

  if (req.method === 'OPTIONS') { res.writeHead(204).end(); return }

  const url = new URL(req.url, 'http://x')

  const match = url.pathname.match(/^\/docs\/(.+)$/)

  if (req.method === 'DELETE' && match) {
    const name = decodeURIComponent(match[1])
    const db = openDb()
    try {
      // Mark deleted FIRST so SecureSQLite blocks re-persistence when connections close,
      // then notify all connected clients so they redirect before being kicked
      blockSaving(name)
      const doc = server.documents?.get(name)
      if (doc) {
        try { doc.broadcastStateless(JSON.stringify({ type: 'document-deleted' })) } catch {}
      }

      await dbRun(db, 'DELETE FROM documents WHERE name = ?', [name])
      await dbRun(db, 'DELETE FROM document_meta WHERE name = ?', [name])
      server.closeConnections(name)

      res.writeHead(200)
      res.end(JSON.stringify({ ok: true }))
    } catch (err) {
      blockedUntil.delete(name)
      res.writeHead(500)
      res.end(JSON.stringify({ error: err.message }))
    } finally {
      db.close()
    }
    return
  }

  // Restore a doc from a Yjs binary snapshot (used after inactivity expiry)
  if (req.method === 'POST' && match) {
    const name = decodeURIComponent(match[1])
    const chunks = []
    const MAX_BODY = 10 * 1024 * 1024
    let totalBytes = 0
    let tooLarge = false
    req.on('data', chunk => {
      totalBytes += chunk.length
      if (totalBytes > MAX_BODY) {
        tooLarge = true
        res.writeHead(413).end(JSON.stringify({ error: 'Body too large' }))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('end', async () => {
      if (tooLarge) return
      const data = Buffer.concat(chunks)
      if (!data.length) { res.writeHead(400).end(JSON.stringify({ error: 'Empty body' })); return }
      const db = openDb()
      try {
        await dbRun(db,
          `INSERT INTO documents (name, data) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET data = ?`,
          [name, data, data]
        )
        blockedUntil.delete(name)
        await touchMeta(name)
        res.writeHead(200)
        res.end(JSON.stringify({ ok: true }))
      } catch (err) {
        res.writeHead(500)
        res.end(JSON.stringify({ error: err.message }))
      } finally {
        db.close()
      }
    })
    return
  }

  if (req.method === 'GET' && url.pathname === '/admin/stats') {
    if (!ADMIN_PASSWORD) {
      res.writeHead(503).end(JSON.stringify({ error: 'ADMIN_PASSWORD not configured' }))
      return
    }
    if (req.headers['authorization'] !== `Bearer ${ADMIN_PASSWORD}`) {
      res.writeHead(401).end(JSON.stringify({ error: 'Unauthorized' }))
      return
    }
    const db = openDb()
    try {
      const [{ total }]       = await dbAll(db, `SELECT COUNT(*) as total FROM documents`)
      const [{ today }]       = await dbAll(db, `SELECT COUNT(*) as today FROM document_meta WHERE updated_at >= datetime('now', '-1 day')`)
      const [{ week }]        = await dbAll(db, `SELECT COUNT(*) as week  FROM document_meta WHERE updated_at >= datetime('now', '-7 days')`)
      const [{ pingsTotal }]  = await dbAll(db, `SELECT COUNT(*) as pingsTotal FROM ping_log`).catch(() => [{ pingsTotal: 0 }])
      const [{ pingsToday }]  = await dbAll(db, `SELECT COUNT(*) as pingsToday FROM ping_log WHERE created_at >= datetime('now', '-1 day')`).catch(() => [{ pingsToday: 0 }])
      const [{ pingsWeek }]   = await dbAll(db, `SELECT COUNT(*) as pingsWeek  FROM ping_log WHERE created_at >= datetime('now', '-7 days')`).catch(() => [{ pingsWeek: 0 }])
      res.writeHead(200).end(JSON.stringify({
        docs:  { total, today, week, live: server.documents?.size ?? 0 },
        pings: { total: pingsTotal, today: pingsToday, week: pingsWeek },
      }))
    } catch (err) {
      res.writeHead(500).end(JSON.stringify({ error: err.message }))
    } finally {
      db.close()
    }
    return
  }

  res.writeHead(404)
  res.end(JSON.stringify({ error: 'Not found' }))
}).listen(API_PORT, () => {
  console.log(`[api] HTTP API running on :${API_PORT}`)
})
