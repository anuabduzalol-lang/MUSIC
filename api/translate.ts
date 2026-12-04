export default async function handler(req: any, res: any) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = (process.env.GROQ_API_KEY || process.env.VITE_GROQ_API_KEY || '').trim();
  if (!apiKey) {
    return res.status(500).json({ error: 'Server GROQ_API_KEY is not configured' });
  }

  try {
    const { lines, systemInstruction } = req.body || {};
    if (!Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ error: 'Missing lines array' });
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
      return res.status(upstream.status).json(data);
    }

    return res.status(200).json(data);
  } catch (err: any) {
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
}
