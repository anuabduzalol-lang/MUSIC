import fs from 'fs';
import path from 'path';

/**
 * Netlify Function v2 — кэши матни тарҷумашуда
 * GET  /api/lyrics-cache?id=<trackId>  -> { exists: boolean, data?: object }
 * POST /api/lyrics-cache  body: { id, isAlreadyTajik, isApproxSync, lines, ... }
 *
 * Файлҳои муваққатӣ дар /tmp — байни instance-ҳо нигоҳ дошта намешаванд.
 * Клиент ба localStorage бармегардад, пас кэш-мисс бениҳод аст.
 */

const CACHE_DIR = path.join('/tmp', 'lyrics-cache');
const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

function ensureDir(): void {
  try {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
  } catch {
    /* ignore */
  }
}

export default async (req: Request) => {
  try {
    if (req.method === 'GET') {
      const url = new URL(req.url);
      const id = String(url.searchParams.get('id') || '').trim();
      if (!VALID_ID.test(id)) {
        return json({ exists: false });
      }
      try {
        const raw = fs.readFileSync(path.join(CACHE_DIR, `${id}.json`), 'utf8');
        const data = JSON.parse(raw);
        return json({ exists: true, data });
      } catch {
        return json({ exists: false });
      }
    }

    if (req.method === 'POST') {
      const body = await req.json();
      const id = String(body?.id ?? '').trim();
      if (!VALID_ID.test(id)) {
        return json({ error: 'Invalid id' }, 400);
      }
      ensureDir();
      fs.writeFileSync(path.join(CACHE_DIR, `${id}.json`), JSON.stringify(body));
      return json({ ok: true });
    }

    return json({ error: 'Method not allowed' }, 405);
  } catch (err: any) {
    return json({ error: err?.message || 'Internal error' }, 500);
  }
};
