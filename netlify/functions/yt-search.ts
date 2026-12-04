/**
 * Netlify Function v2 — ҷустуҷӯи видео аз YouTube
 * Асосӣ: /api/yt-search?q=...  (тавассути netlify.toml redirect)
 */
export default async (req: Request) => {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  try {
    const url = new URL(req.url);
    const q = String(url.searchParams.get('q') || '').trim();
    if (!q) {
      return json({ error: 'Missing query parameter q' }, 400);
    }

    const searchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`;
    const response = await fetch(searchUrl, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'en-US,en;q=0.9',
      },
    });

    if (!response.ok) {
      return json({ error: `YouTube search failed (${response.status})` }, 502);
    }

    const html = await response.text();
    const match = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    if (!match || !match[1]) {
      return json({ error: 'Video not found' }, 404);
    }

    return json({ videoId: match[1] }, 200);
  } catch (err: any) {
    return json({ error: err?.message || 'Internal error' }, 500);
  }
};
