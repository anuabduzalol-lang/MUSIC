/**
 * Netlify Function v2 — тарҷума тавассути Groq API
 * Асосӣ: /api/translate  (тавассути netlify.toml redirect)
 */
export default async (req: Request, context: any) => {
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });

  if (req.method !== 'POST') {
    return json({ error: 'Method not allowed' }, 405);
  }

  const apiKey = String(
    context?.env?.GROQ_API_KEY || process.env.GROQ_API_KEY || ''
  ).trim();
  if (!apiKey) {
    return json({ error: 'Server GROQ_API_KEY is not configured' }, 500);
  }

  try {
    const body = await req.json();
    const lines = body?.lines;
    const systemInstruction = body?.systemInstruction;
    if (!Array.isArray(lines) || lines.length === 0) {
      return json({ error: 'Missing lines array' }, 400);
    }

    const userPrompt = `Ин ${lines.length} сатри сурудро коркард кун ва ТАНҲО массиви JSON баргардон (бо ҳамон шумора ва тартиб, ҳар элемент шакли {"p": "...", "t": "..."} дошта бошад):\n${JSON.stringify(
      lines.map((l: string, idx: number) => ({ index: idx, text: l }))
    )}`;

    const upstream = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-120b',
        temperature: 0.2,
        max_completion_tokens: 4096,
        messages: [
          { role: 'system', content: String(systemInstruction || '') },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    const data = await upstream.json();
    if (!upstream.ok) {
      return json(data, upstream.status);
    }
    return json(data, 200);
  } catch (err: any) {
    return json({ error: err?.message || 'Internal error' }, 500);
  }
};
