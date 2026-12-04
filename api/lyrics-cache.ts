import fs from 'fs';
import path from 'path';

/**
 * Serverless cache for translated lyrics.
 * GET  /api/lyrics-cache?id=<trackId>  -> { exists: boolean, data?: object }
 * POST /api/lyrics-cache  body: { id, isAlreadyTajik, isApproxSync, lines, ... }
 *
 * NOTE: Vercel serverless filesystem is ephemeral — files live in /tmp
 * and survive only for the lifetime of the warm instance. The client
 * falls back to localStorage, so a cache miss is harmless.
 */

const CACHE_DIR = path.join('/tmp', 'lyrics-cache');
const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;

function ensureDir(): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

export default async function handler(req: any, res: any) {
  try {
    if (req.method === 'GET') {
      const id = String(req.query?.id || '').trim();
      if (!VALID_ID.test(id)) {
        return res.status(200).json({ exists: false });
      }
      try {
        const raw = fs.readFileSync(path.join(CACHE_DIR, `${id}.json`), 'utf8');
        const data = JSON.parse(raw);
        return res.status(200).json({ exists: true, data });
      } catch {
        return res.status(200).json({ exists: false });
      }
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      const id = String(body?.id ?? '').trim();
      if (!VALID_ID.test(id)) {
        return res.status(400).json({ error: 'Invalid id' });
      }
      ensureDir();
      fs.writeFileSync(path.join(CACHE_DIR, `${id}.json`), JSON.stringify(body));
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: 'Method not allowed' });
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
}
