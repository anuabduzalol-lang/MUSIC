import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  Search, Play, Pause, Volume2, VolumeX, Upload, ArrowLeft,
  Moon, Sun, AlertCircle, Music, Loader2,
  RefreshCw, Clock, Languages, Disc3, Key, Check
} from 'lucide-react';

/**
 * ============================================================================
 * LRC PARSER & TIMING ESTIMATOR (PRESERVED LOGIC)
 * ============================================================================
 */

// Parse standard LRC format: [mm:ss.xx] Lyric text
function parseLRC(lrcText, durationSec = 180) {
  if (!lrcText || typeof lrcText !== 'string') return [];
  const lines = lrcText.split(/\r?\n/);
  const parsed = [];
  const timeRegex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]/g;

  for (const rawLine of lines) {
    const matches = [...rawLine.matchAll(timeRegex)];
    const text = rawLine.replace(timeRegex, '').trim();
    if (!text) continue;

    if (matches.length > 0) {
      for (const m of matches) {
        const mins = parseInt(m[1], 10);
        const secs = parseInt(m[2], 10);
        const msStr = m[3] || '0';
        const ms = parseInt(msStr.padEnd(3, '0'), 10);
        const time = mins * 60 + secs + ms / 1000;
        parsed.push({ time, text });
      }
    }
  }

  parsed.sort((a, b) => a.time - b.time);
  return parsed.map((item, idx) => ({
    id: idx,
    time: item.time,
    endTime: parsed[idx + 1] ? parsed[idx + 1].time : Math.max(item.time + 5, durationSec),
    original: item.text,
    pronunciation: '',
    translation: '',
    isTranslating: false,
  }));
}

// Estimate timestamps proportionally based on character count when only plainLyrics exist
function estimateTimestamps(plainText, durationSec = 180) {
  if (!plainText || typeof plainText !== 'string') return [];
  const rawLines = plainText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (rawLines.length === 0) return [];

  const totalChars = rawLines.reduce((acc, l) => acc + Math.max(l.length, 4), 0);
  const introOffset = durationSec > 20 ? 3 : 0;
  const usableDuration = Math.max(durationSec - introOffset * 2, rawLines.length * 1.5);

  let currentTime = introOffset;
  return rawLines.map((text, idx) => {
    const weight = Math.max(text.length, 4) / totalChars;
    const lineDuration = weight * usableDuration;
    const startTime = currentTime;
    currentTime += lineDuration;
    return {
      id: idx,
      time: Number(startTime.toFixed(2)),
      endTime: Number(currentTime.toFixed(2)),
      original: text,
      pronunciation: '',
      translation: '',
      isTranslating: false,
    };
  });
}

// Detect if a line is already written predominantly in Tajik Cyrillic
function isTajikScript(lines) {
  const sample = lines.slice(0, 8).map((l) => l.original).join(' ');
  const tajikSpecific = /[ғӣқӯҳҷҒӢҚӮҲҶ]/;
  const cyrillicChars = (sample.match(/[а-яА-ЯёЁғӣқӯҳҷҒӢҚӮҲҶ]/g) || []).length;
  const latinChars = (sample.match(/[a-zA-Z]/g) || []).length;
  if (tajikSpecific.test(sample)) return true;
  return cyrillicChars > 15 && latinChars === 0 && tajikSpecific.test(lines.map((l) => l.original).join(' '));
}

// Binary search for active lyric index given current audio playback time
function findActiveLineIndex(lines, currentTime) {
  if (!lines || lines.length === 0) return -1;
  if (currentTime < lines[0].time) return -1;

  let low = 0;
  let high = lines.length - 1;
  let result = 0;

  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    if (lines[mid].time <= currentTime) {
      result = mid;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return result;
}

/**
 * ============================================================================
 * GEMINI API TRANSLATION & TAJIK CYRILLIC PRONUNCIATION SERVICE (PRESERVED)
 * ============================================================================
 */
const TRANSLATION_CACHE_PREFIX = 'lyrics_studio_cache_v1_';
const FULL_CACHE_PREFIX = 'lyrics_studio_full_v1_';
const GEMINI_KEY_STORAGE = 'lyrics_studio_gemini_api_key';
const OPENROUTER_DEFAULT_MODEL = 'nvidia/nemotron-3-ultra-550b-a55b:free';
const GROQ_DEFAULT_MODEL = 'openai/gpt-oss-120b';

function getApiKeys() {
  const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(GEMINI_KEY_STORAGE) : '';
  const envKey =
    (import.meta as any)?.env?.VITE_GROQ_API_KEY ||
    (import.meta as any)?.env?.VITE_OPENROUTER_API_KEY ||
    (import.meta as any)?.env?.VITE_GEMINI_API_KEY ||
    '';
  const raw = (stored || envKey || '').trim();
  if (!raw) return [];
  return raw
    .split(/[\s,;\n]+/)
    .map((k) => k.trim())
    .filter(Boolean);
}

function getGeminiApiKey() {
  return getApiKeys()[0] || '';
}

function extractJsonArray(rawText) {
  let cleaned = String(rawText || '').trim();
  // Remove reasoning blocks if model outputs <think>...</think>
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // Remove markdown code fences
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();

  try {
    const direct = JSON.parse(cleaned);
    if (Array.isArray(direct)) return direct;
    if (direct && Array.isArray(direct.items)) return direct.items;
    if (direct && Array.isArray(direct.lines)) return direct.lines;
    if (direct && Array.isArray(direct.translations)) return direct.translations;
  } catch {
    // Fallback: extract first JSON array substring
  }

  const startIdx = cleaned.indexOf('[');
  const endIdx = cleaned.lastIndexOf(']');
  if (startIdx !== -1 && endIdx > startIdx) {
    const slice = cleaned.slice(startIdx, endIdx + 1);
    const parsed = JSON.parse(slice);
    if (Array.isArray(parsed)) return parsed;
  }
  throw new Error('INVALID_JSON_FORMAT');
}

async function callOpenRouterTranslation(apiKey, batchLines, systemInstruction) {
  const userPrompt = `Ин ${batchLines.length} сатри сурудро коркард кун ва ТАНҲО массиви JSON баргардон (бо ҳамон шумора ва тартиб, ҳар элемент шакли {"p": "...", "t": "..."} дошта бошад):\n${JSON.stringify(
    batchLines.map((l, idx) => ({ index: idx, text: l }))
  )}`;

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': typeof window !== 'undefined' ? window.location.origin : 'http://localhost:5173',
      'X-Title': 'Lyrics Studio Tajik',
    },
    body: JSON.stringify({
      model: OPENROUTER_DEFAULT_MODEL,
      temperature: 0.2,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    const err: any = new Error(`API_ERROR_${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const rawText = data?.choices?.[0]?.message?.content;
  if (!rawText) throw new Error('EMPTY_LLM_RESPONSE');
  return extractJsonArray(rawText);
}

async function callGeminiTranslation(apiKey, batchLines, systemInstruction) {
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${apiKey}`;
  const payload = {
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: `Ин ${batchLines.length} сатри сурудро коркард кун:\n${JSON.stringify(
              batchLines.map((l, idx) => ({ index: idx, text: l }))
            )}`,
          },
        ],
      },
    ],
    systemInstruction: {
      parts: [{ text: systemInstruction }],
    },
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            p: {
              type: 'STRING',
              description: 'Талаффуз бо кириллии тоҷикӣ (ё сатри холӣ агар матн аллакай тоҷикӣ бошад)',
            },
            t: {
              type: 'STRING',
              description: 'Тарҷумаи маъноӣ ба забони тоҷикӣ',
            },
          },
          required: ['p', 't'],
        },
      },
    },
  };

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const err: any = new Error(`API_ERROR_${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) throw new Error('EMPTY_LLM_RESPONSE');
  return extractJsonArray(rawText);
}

async function callGroqTranslation(apiKey, batchLines, systemInstruction) {
  const userPrompt = `Ин ${batchLines.length} сатри сурудро коркард кун ва ТАНҲО массиви JSON баргардон (бо ҳамон шумора ва тартиб, ҳар элемент шакли {"p": "...", "t": "..."} дошта бошад):\n${JSON.stringify(
    batchLines.map((l, idx) => ({ index: idx, text: l }))
  )}`;

  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: GROQ_DEFAULT_MODEL,
      temperature: 0.2,
      max_completion_tokens: 4096,
      messages: [
        { role: 'system', content: systemInstruction },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    const err: any = new Error(`API_ERROR_${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const rawText = data?.choices?.[0]?.message?.content;
  if (!rawText) throw new Error('EMPTY_LLM_RESPONSE');
  return extractJsonArray(rawText);
}

async function callServerTranslate(batchLines, systemInstruction) {
  const response = await fetch('/api/translate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ lines: batchLines, systemInstruction }),
  });

  if (!response.ok) {
    const err: any = new Error(`API_ERROR_${response.status}`);
    err.status = response.status;
    throw err;
  }

  const data = await response.json();
  const rawText = data?.choices?.[0]?.message?.content;
  if (!rawText) throw new Error('EMPTY_LLM_RESPONSE');
  return extractJsonArray(rawText);
}

async function fetchBatchTranslationWithRetry(batchLines, isAlreadyTajik, retries = 3) {
  const apiKeys = getApiKeys();

  const systemInstruction = isAlreadyTajik
    ? `Ту муаллими забон ва тарҷумони касбӣ ҳастӣ. Барои ҳар як сатри суруди тоҷикӣ, маънои содда ва адабии онро ба забони тоҷикӣ ("t") навис ва барои талаффуз ("p") сатри холиро ("") баргардон. Ҷавоб бояд қатъиян массиви JSON бошад ва шумораи элементҳо баробари шумораи сатрҳои воридшуда бошад.`
    : `Ту муаллими забон ва тарҷумони касбӣ ҳастӣ. Барои ҳар як сатри суруд:
1) "p": Тарзи хониши дақиқи сатрро бо ҳуруфи кириллии тоҷикӣ навис (масалан, англисӣ "I love you" -> "Ай лав ю", испанӣ "Despacito" -> "Деспасито").
2) "t": Тарҷумаи маъноии зебо ва фаҳморо ба забони тоҷикӣ (кириллӣ) навис.
Ҷавоб бояд ТАНҲО массиви JSON бошад (бе матни иловагӣ), ва шумораи элементҳо бояд 1 ба 1 бо сатрҳои воридшуда мувофиқат кунад.`;

  let delay = 1200;
  let keyIdx = 0;

  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      if (apiKeys.length === 0) {
        return await callServerTranslate(batchLines, systemInstruction);
      }

      const currentKey = apiKeys[keyIdx % apiKeys.length];
      const isGeminiKey = currentKey.startsWith('AIza');
      const isGroqKey = currentKey.startsWith('gsk_');

      const parsed = isGroqKey
        ? await callGroqTranslation(currentKey, batchLines, systemInstruction)
        : isGeminiKey
        ? await callGeminiTranslation(currentKey, batchLines, systemInstruction)
        : await callOpenRouterTranslation(currentKey, batchLines, systemInstruction);
      return parsed;
    } catch (err: any) {
      const status = err?.status;
      if (status === 429 && apiKeys.length > 1 && keyIdx < apiKeys.length - 1) {
        keyIdx++;
        continue;
      }
      if (attempt === retries) throw err;
      if (status === 429 && apiKeys.length > 0) {
        keyIdx++;
      }
      await new Promise((res) => setTimeout(res, delay));
      delay *= 2;
    }
  }
}

/**
 * ============================================================================
 * HELPERS: TIME FORMATTING, WORD DISTRIBUTION & COVER DOMINANT COLOR SAMPLER
 * ============================================================================
 */
function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

// Split text into words and compute proportional activation windows [0..1].
// Longer words take longer to sing; punctuation adds a short breath after the word.
function computeWordTimings(text) {
  if (!text) return [];
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const weights = words.map((w) => {
    const letters = w.replace(/[^\p{L}\p{N}]/gu, '').length;
    const pause = /[,;:.!?…—–]$/.test(w) ? 1.5 : 0;
    return Math.max(letters, 2) + pause;
  });
  const totalWeight = weights.reduce((x, y) => x + y, 0);
  let acc = 0;
  return words.map((word, idx) => {
    const startRatio = acc / totalWeight;
    acc += weights[idx];
    const endRatio = acc / totalWeight;
    return { word, startRatio, endRatio };
  });
}

const RTL_CHARS = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;

// Extract 2 dominant colors from cover artwork via tiny canvas sampler
function extractCoverColors(imageUrl, callback) {
  if (!imageUrl) {
    callback(['#1e1b4b', '#312e81']);
    return;
  }
  const img = new Image();
  img.crossOrigin = 'Anonymous';
  img.onload = () => {
    try {
      const canvas = document.createElement('canvas');
      const size = 24;
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, size, size);
      const { data } = ctx.getImageData(0, 0, size, size);

      let r1 = 0, g1 = 0, b1 = 0, c1 = 0;
      let r2 = 0, g2 = 0, b2 = 0, c2 = 0;

      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        // Skip near-pure black or pure white pixels
        if (lum < 18 || lum > 242) continue;

        if (i < data.length / 2) {
          r1 += r; g1 += g; b1 += b; c1++;
        } else {
          r2 += r; g2 += g; b2 += b; c2++;
        }
      }

      if (c1 > 0 && c2 > 0) {
        const col1 = `rgb(${Math.round(r1 / c1)}, ${Math.round(g1 / c1)}, ${Math.round(b1 / c1)})`;
        const col2 = `rgb(${Math.round(r2 / c2)}, ${Math.round(g2 / c2)}, ${Math.round(b2 / c2)})`;
        callback([col1, col2]);
      } else {
        callback(['#1e1b4b', '#312e81']);
      }
    } catch {
      callback(['#1e1b4b', '#312e81']);
    }
  };
  img.onerror = () => callback(['#1e1b4b', '#312e81']);
  img.src = imageUrl;
}

/**
 * ============================================================================
 * WORD-BY-WORD REVEAL TEXT RENDERER
 * ============================================================================
 */
const WordRevealText = React.memo(function WordRevealText({
  text,
  isActive,
  isPast,
  lineProgress,
  reducedMotion,
  className,
  inactiveClassName,
}) {
  const wordTokens = useMemo(() => computeWordTimings(text), [text]);
  const isRtl = useMemo(() => RTL_CHARS.test(text || ''), [text]);

  if (!text) return null;

  // Non-active lines render as clean static text for peak 60fps performance
  if (!isActive) {
    return (
      <p className={`${className} ${inactiveClassName}`} dir="auto">
        {text}
      </p>
    );
  }

  // The line finishes filling slightly before the next one starts
  const p = isPast ? 1 : Math.min(1, lineProgress / 0.94);

  return (
    <p className={className} aria-label={text} dir="auto">
      {wordTokens.map((token, idx) => {
        const span = Math.max(token.endRatio - token.startRatio, 0.0001);
        // 0 = not sung yet, 1 = fully sung; moves continuously with the music
        const wp = Math.min(1, Math.max(0, (p - token.startRatio) / span));

        let style;
        if (reducedMotion) {
          style = {
            opacity: wp > 0 ? 1 : 0.4,
            transition: 'opacity 200ms ease-out',
          };
        } else {
          // Soft-edged fill that sweeps through the word (karaoke style)
          const SOFT = 22;
          const edge = wp * (100 + SOFT) - SOFT;
          const mask = `linear-gradient(${isRtl ? 270 : 90}deg, #000 ${edge.toFixed(
            1
          )}%, rgba(0,0,0,0.34) ${(edge + SOFT).toFixed(1)}%)`;
          // Gentle lift while the word is being sung, settles when done
          const eased = 1 - (1 - wp) * (1 - wp);
          style = {
            WebkitMaskImage: mask,
            maskImage: mask,
            transform: `translate3d(0, ${((1 - eased) * 2).toFixed(2)}px, 0)`,
          };
        }

        return (
          <React.Fragment key={idx}>
            <span
              style={style}
              className="inline-block py-[0.12em] -my-[0.12em] will-change-transform"
            >
              {token.word}
            </span>
            {idx < wordTokens.length - 1 ? ' ' : null}
          </React.Fragment>
        );
      })}
    </p>
  );
});

/**
 * ============================================================================
 * MEMOIZED FREE-FLOATING LYRIC LINE COMPONENT
 * ============================================================================
 */
const LyricLineItem = React.memo(
  function LyricLineItem({
    line,
    index,
    status, // 'past' | 'active' | 'future'
    distance,
    lineProgress, // 0..1 only when status === 'active', else 0
    origEmph,
    pronEmph,
    transEmph,
    isAlreadyTajik,
    darkMode,
    reducedMotion,
    onSelect,
    registerRef,
  }) {
    const isActive = status === 'active';
    const isPast = status === 'past';
    const isFuture = status === 'future';

    // Apple Music style depth: inactive lines scale down, dim, and blur slightly with distance
    const containerStyle = useMemo(() => {
      if (isActive) {
        return {
          opacity: 1,
          transform: 'translate3d(0, 0px, 0) scale(1)',
          filter: 'blur(0px)',
        };
      }
      const clampedDist = Math.min(distance, 4);
      const blurPx = reducedMotion ? 0 : Math.min(2, 0.6 + clampedDist * 0.35);

      if (isPast) {
        return {
          opacity: 0.35,
          transform: reducedMotion
            ? 'scale(0.84)'
            : 'translate3d(0, -4px, 0) scale(0.84)',
          filter: `blur(${blurPx}px)`,
        };
      }
      // Future lines wait softly below
      return {
        opacity: distance <= 2 ? 0.28 : 0.14,
        transform: reducedMotion
          ? 'scale(0.84)'
          : 'translate3d(0, 6px, 0) scale(0.84)',
        filter: `blur(${blurPx}px)`,
      };
    }, [isActive, isPast, isFuture, distance, reducedMotion]);

    return (
      <div
        ref={(el) => registerRef(index, el)}
        onClick={() => onSelect(line, index)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(line, index);
          }
        }}
        style={containerStyle}
        className="group relative cursor-pointer select-none py-4 sm:py-5 px-2 sm:px-4 rounded-2xl origin-left transition-[transform,opacity,filter] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] hover:!opacity-95 hover:!blur-0 focus:outline-none"
      >
        {/* Minimal hover-only timestamp indicator */}
        <span
          className={`pointer-events-none absolute -top-1 left-2 sm:left-4 text-[11px] font-mono tabular-nums opacity-0 group-hover:opacity-75 transition-opacity duration-200 ${
            darkMode ? 'text-white/70' : 'text-slate-700'
          }`}
        >
          {formatTime(line.time)}
        </span>

        {/* Layer 1: ORIGINAL (32-44px bold tight tracking when active) */}
        <WordRevealText
          text={line.original}
          isActive={isActive}
          isPast={isPast}
          lineProgress={lineProgress}
          reducedMotion={reducedMotion}
          className={`tracking-tight leading-[1.16] text-[28px] sm:text-[34px] md:text-[38px] font-extrabold transition-colors duration-300 ${
            origEmph
              ? darkMode
                ? 'text-white drop-shadow-[0_2px_18px_rgba(255,255,255,0.18)]'
                : 'text-slate-950'
              : darkMode
              ? 'text-white/30'
              : 'text-slate-900/30'
          }`}
          inactiveClassName=""
        />

        {/* Layer 2: PRONUNCIATION IN TAJIK CYRILLIC (20-24px) */}
        {!isAlreadyTajik && (
          <div className="mt-2">
            {line.isTranslating ? (
              <div
                className={`h-5 w-48 rounded-full animate-pulse ${
                  darkMode ? 'bg-white/10' : 'bg-slate-900/10'
                }`}
              />
            ) : (
              line.pronunciation && (
                <WordRevealText
                  text={line.pronunciation}
                  isActive={isActive}
                  isPast={isPast}
                  lineProgress={lineProgress}
                  reducedMotion={reducedMotion}
                  className={`leading-snug text-[19px] sm:text-[22px] font-bold transition-colors duration-300 ${
                    pronEmph
                      ? darkMode
                        ? 'text-sky-300 drop-shadow-[0_2px_12px_rgba(125,211,252,0.25)]'
                        : 'text-sky-700'
                      : darkMode
                      ? 'text-sky-200/30'
                      : 'text-sky-900/30'
                  }`}
                  inactiveClassName=""
                />
              )
            )}
          </div>
        )}

        {/* Layer 3: TAJIK TRANSLATION (18-22px) */}
        <div className="mt-1.5">
          {line.isTranslating ? (
            <div
              className={`h-5 w-64 rounded-full animate-pulse ${
                darkMode ? 'bg-white/10' : 'bg-slate-900/10'
              }`}
            />
          ) : (
            line.translation && (
              <WordRevealText
                text={line.translation}
                isActive={isActive}
                isPast={isPast}
                lineProgress={lineProgress}
                reducedMotion={reducedMotion}
                className={`leading-snug text-[17px] sm:text-[20px] font-semibold transition-colors duration-300 ${
                  transEmph
                    ? darkMode
                      ? 'text-amber-300 drop-shadow-[0_2px_12px_rgba(252,211,77,0.22)]'
                      : 'text-amber-700'
                    : darkMode
                    ? 'text-amber-200/30'
                    : 'text-amber-900/30'
                }`}
                inactiveClassName=""
              />
            )
          )}
        </div>
      </div>
    );
  },
  (prev, next) => {
    // Only re-render when status/distance changes, line is active, or translation/emphasis updates
    if (prev.status !== next.status) return false;
    if (next.status === 'active' && prev.lineProgress !== next.lineProgress) return false;
    if (prev.distance !== next.distance) return false;
    if (prev.line !== next.line) return false;
    if (
      prev.origEmph !== next.origEmph ||
      prev.pronEmph !== next.pronEmph ||
      prev.transEmph !== next.transEmph ||
      prev.isAlreadyTajik !== next.isAlreadyTajik ||
      prev.darkMode !== next.darkMode ||
      prev.reducedMotion !== next.reducedMotion
    ) {
      return false;
    }
    return true;
  }
);

/**
 * ============================================================================
 * IOS 26 LIQUID GLASS SEGMENTED CONTROL (EMPHASIS MULTI-SELECT)
 * ============================================================================
 */
const LiquidGlassSegmentedControl = React.memo(function LiquidGlassSegmentedControl({
  options,
  selected,
  onToggle,
  darkMode,
  reduceTransparency,
  tintColor,
}) {
  const [stretchingIdx, setStretchingIdx] = useState(null);

  const handlePress = (id, idx) => {
    setStretchingIdx(idx);
    onToggle(id);
    window.setTimeout(() => {
      setStretchingIdx((cur) => (cur === idx ? null : cur));
    }, 280);
  };

  return (
    <div
      role="group"
      aria-label="Танзимоти таъкид"
      style={{
        background: reduceTransparency
          ? darkMode
            ? 'rgba(18, 20, 28, 0.96)'
            : 'rgba(255, 255, 255, 0.96)'
          : darkMode
          ? `linear-gradient(135deg, rgba(255,255,255,0.09), rgba(255,255,255,0.04))`
          : `linear-gradient(135deg, rgba(255,255,255,0.75), rgba(255,255,255,0.55))`,
        boxShadow: darkMode
          ? '0 8px 32px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.32)'
          : '0 8px 28px rgba(15,23,42,0.10), inset 0 1px 0 rgba(255,255,255,0.9)',
        borderColor: darkMode ? 'rgba(255,255,255,0.18)' : 'rgba(15,23,42,0.12)',
      }}
      className="liquid-glass inline-flex items-center p-1 rounded-full border backdrop-blur-2xl backdrop-saturate-[180%]"
    >
      {options.map((opt, idx) => {
        const isSelected = selected.includes(opt.id);
        const isStretching = stretchingIdx === idx;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => handlePress(opt.id, idx)}
            aria-pressed={isSelected}
            style={
              isSelected
                ? {
                    background: darkMode
                      ? `linear-gradient(180deg, rgba(255,255,255,0.24) 0%, rgba(255,255,255,0.11) 100%)`
                      : `linear-gradient(180deg, rgba(255,255,255,0.98) 0%, rgba(241,245,249,0.9) 100%)`,
                    boxShadow: darkMode
                      ? `0 4px 16px rgba(0,0,0,0.28), inset 0 1px 0 rgba(255,255,255,0.45), 0 0 18px ${tintColor}33`
                      : '0 3px 12px rgba(15,23,42,0.12), inset 0 1px 0 rgba(255,255,255,1)',
                    transform: isStretching ? 'scaleX(1.08) scaleY(0.95)' : 'scale(1)',
                  }
                : {
                    transform: isStretching ? 'scale(0.95)' : 'scale(1)',
                  }
            }
            className={`relative min-h-[38px] sm:min-h-[40px] px-3.5 sm:px-4 rounded-full text-xs sm:text-sm font-semibold transition-all duration-300 ease-[cubic-bezier(0.34,1.56,0.64,1)] active:scale-[0.97] flex items-center gap-1.5 ${
              isSelected
                ? darkMode
                  ? 'text-white'
                  : 'text-slate-950'
                : darkMode
                ? 'text-white/60 hover:text-white/90'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full transition-opacity ${
                isSelected ? 'opacity-100' : 'opacity-30'
              } ${opt.dotClass}`}
            />
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
});

/**
 * ============================================================================
 * MAIN APPLICATION COMPONENT
 * ============================================================================
 */
export default function App() {
  // Theme state (Dark default)
  const [darkMode, setDarkMode] = useState(() => {
    try {
      const saved = localStorage.getItem('lyrics_studio_theme');
      if (saved) return saved === 'dark';
      return true;
    } catch {
      return true;
    }
  });

  // Accessibility media queries: reduced motion & reduced transparency
  const [reducedMotion, setReducedMotion] = useState(false);
  const [reduceTransparency, setReduceTransparency] = useState(false);

  useEffect(() => {
    const motionMQ = window.matchMedia('(prefers-reduced-motion: reduce)');
    const transMQ = window.matchMedia('(prefers-reduced-transparency: reduce)');
    const contrastMQ = window.matchMedia('(prefers-contrast: more)');

    const updatePrefs = () => {
      setReducedMotion(motionMQ.matches);
      setReduceTransparency(transMQ.matches || contrastMQ.matches);
    };
    updatePrefs();

    motionMQ.addEventListener('change', updatePrefs);
    transMQ.addEventListener('change', updatePrefs);
    contrastMQ.addEventListener('change', updatePrefs);
    return () => {
      motionMQ.removeEventListener('change', updatePrefs);
      transMQ.removeEventListener('change', updatePrefs);
      contrastMQ.removeEventListener('change', updatePrefs);
    };
  }, []);

  // Emphasis multi-select state: ['original', 'pronunciation', 'translation']
  const [emphasis, setEmphasis] = useState(() => {
    try {
      const saved = localStorage.getItem('lyrics_studio_emphasis');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {
      // ignore storage errors
    }
    return ['original', 'pronunciation', 'translation'];
  });

  // Navigation & Search states
  const [view, setView] = useState('search'); // 'search' | 'song'
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [hasSearched, setHasSearched] = useState(false);
  const [isOffline, setIsOffline] = useState(!navigator.onLine);

  // Selected Song, Dominant Cover Colors & Lyrics states
  const [selectedSong, setSelectedSong] = useState(null);
  const [coverColors, setCoverColors] = useState(['#1e1b4b', '#312e81']);
  const [lyrics, setLyrics] = useState([]);
  const [isApproxSync, setIsApproxSync] = useState(false);
  const [isAlreadyTajik, setIsAlreadyTajik] = useState(false);
  const [isLoadingLyrics, setIsLoadingLyrics] = useState(false);
  const [lyricsError, setLyricsError] = useState('');
  const [translationProgress, setTranslationProgress] = useState({ done: 0, total: 0 });
  const [translationError, setTranslationError] = useState('');

  // Audio playback states (driven by requestAnimationFrame while playing)
  const audioRef = useRef(null);
  const ytPlayerRef = useRef(null);
  const ytContainerRef = useRef(null);
  const [ytVideoId, setYtVideoId] = useState('');
  const [ytReady, setYtReady] = useState(false);
  const [audioSrc, setAudioSrc] = useState('');
  const [audioStatus, setAudioStatus] = useState('idle'); // 'idle' | 'downloading' | 'ready' | 'error'
  const [audioStatusText, setAudioStatusText] = useState('');
  const [customAudioName, setCustomAudioName] = useState('');
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [activeLineIndex, setActiveLineIndex] = useState(-1);

  // API key modal state
  const [showApiKeyModal, setShowApiKeyModal] = useState(false);
  const [apiKeyInput, setApiKeyInput] = useState(() =>
    typeof localStorage !== 'undefined' ? localStorage.getItem(GEMINI_KEY_STORAGE) || '' : ''
  );
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getGeminiApiKey()));

  // Smooth auto-scroll & 3-second manual scroll pause timer
  const [autoScroll, setAutoScroll] = useState(true);
  const manualScrollTimerRef = useRef(null);
  const isProgrammaticScrollRef = useRef(false);

  // Refs for lyric elements, rAF loop & cancelling in-flight translation batches
  const lineRefs = useRef([]);
  const activeJobIdRef = useRef(0);
  const objectUrlRef = useRef(null);
  const rafIdRef = useRef(null);
  const shouldAutoPlayRef = useRef(false);
  const isUnlockingAudioRef = useRef(false);

  // Load YouTube IFrame API once and manage YouTube player instance
  useEffect(() => {
    const win = window as any;
    const initPlayer = () => {
      if (!ytContainerRef.current || ytPlayerRef.current || !win.YT?.Player) return;
      ytPlayerRef.current = new win.YT.Player(ytContainerRef.current, {
        height: '1',
        width: '1',
        playerVars: {
          autoplay: 0,
          controls: 0,
          playsinline: 1,
          modestbranding: 1,
          rel: 0,
        },
        events: {
          onReady: () => {
            setYtReady(true);
          },
          onStateChange: (event: any) => {
            const YTState = win.YT?.PlayerState;
            if (!YTState) return;
            if (event.data === YTState.PLAYING) {
              setIsPlaying(true);
              const dur = ytPlayerRef.current?.getDuration?.();
              if (dur && dur > 0) setDuration(dur);
            } else if (event.data === YTState.PAUSED) {
              setIsPlaying(false);
            } else if (event.data === YTState.ENDED) {
              setIsPlaying(false);
            }
          },
          onError: () => {
            setIsPlaying(false);
          },
        },
      });
    };

    if (win.YT && win.YT.Player) {
      initPlayer();
    } else {
      const prevReady = win.onYouTubeIframeAPIReady;
      win.onYouTubeIframeAPIReady = () => {
        if (typeof prevReady === 'function') prevReady();
        initPlayer();
      };
      if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
        const tag = document.createElement('script');
        tag.src = 'https://www.youtube.com/iframe_api';
        document.head.appendChild(tag);
      }
    }
  }, []);

  // Load selected ytVideoId into YouTube player when ready
  useEffect(() => {
    const player = ytPlayerRef.current;
    if (!ytReady || !player || !ytVideoId) return;
    try {
      if (isMuted) player.mute();
      else player.unMute();
      if (shouldAutoPlayRef.current) {
        shouldAutoPlayRef.current = false;
        player.loadVideoById(ytVideoId);
      } else {
        player.cueVideoById(ytVideoId);
      }
    } catch {
      // ignore
    }
  }, [ytReady, ytVideoId]);

  // Sync mute state to YouTube player
  useEffect(() => {
    const player = ytPlayerRef.current;
    if (!ytReady || !player) return;
    try {
      if (isMuted) player.mute();
      else player.unMute();
    } catch {
      // ignore
    }
  }, [isMuted, ytReady]);

  // Monitor online/offline status
  useEffect(() => {
    const handleOnline = () => setIsOffline(false);
    const handleOffline = () => setIsOffline(true);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Sync theme to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('lyrics_studio_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore
    }
  }, [darkMode]);

  // Sync emphasis setting to localStorage
  useEffect(() => {
    try {
      localStorage.setItem('lyrics_studio_emphasis', JSON.stringify(emphasis));
    } catch {
      // ignore
    }
  }, [emphasis]);

  // Extract dominant colors when selectedSong changes
  useEffect(() => {
    if (selectedSong?.artwork) {
      extractCoverColors(selectedSong.artwork, setCoverColors);
    } else {
      setCoverColors(['#1e1b4b', '#312e81']);
    }
  }, [selectedSong]);

  // Toggle emphasis layer (keep at least 1 selected)
  const toggleEmphasis = useCallback((layer) => {
    setEmphasis((prev) => {
      if (prev.includes(layer)) {
        if (prev.length === 1) return prev;
        return prev.filter((item) => item !== layer);
      }
      return [...prev, layer];
    });
  }, []);

  // Search songs via iTunes Search API (PRESERVED)
  const handleSearch = async (e, overrideQuery) => {
    if (e) e.preventDefault();
    const term = (overrideQuery !== undefined ? overrideQuery : query).trim();
    if (!term) return;

    if (!navigator.onLine) {
      setSearchError('Пайвастшавӣ ба интернет нест. Лутфан шабакаро санҷед.');
      return;
    }

    setIsSearching(true);
    setSearchError('');
    setHasSearched(true);

    try {
      const url = `https://itunes.apple.com/search?term=${encodeURIComponent(
        term
      )}&media=music&entity=song&limit=18`;
      const res = await fetch(url);
      if (res.status === 429) {
        throw new Error('Дархостҳо аз ҳад зиёд шуданд. Лутфан каме интизор шавед.');
      }
      if (!res.ok) {
        throw new Error('Хатогӣ ҳангоми ҷустуҷӯи суруд.');
      }

      const data = await res.json();
      const results = (data.results || []).map((item) => ({
        id: item.trackId,
        title: item.trackName,
        artist: item.artistName,
        album: item.collectionName,
        artwork: item.artworkUrl100
          ? item.artworkUrl100.replace('100x100bb', '600x600bb')
          : '',
        previewUrl: item.previewUrl || '',
        durationSec: item.trackTimeMillis ? Math.round(item.trackTimeMillis / 1000) : 180,
      }));

      setSearchResults(results);
      if (results.length === 0) {
        setSearchError('Суруд ёфт нашуд');
      }
    } catch (err) {
      setSearchError(err.message || 'Суруд ёфт нашуд');
      setSearchResults([]);
    } finally {
      setIsSearching(false);
    }
  };

  // Load lyrics from LRCLIB (or cache) and auto-download full audio (with local cache)
  const loadSongAndLyrics = useCallback(async (song) => {
    const jobId = ++activeJobIdRef.current;

    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
      audioRef.current.currentTime = 0;
      // Unlock HTML5 audio on mobile browsers (iOS Safari / Android Chrome) inside user tap
      try {
        isUnlockingAudioRef.current = true;
        audioRef.current.src =
          'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        const unlockPromise = audioRef.current.play();
        if (unlockPromise && typeof unlockPromise.then === 'function') {
          unlockPromise
            .then(() => {
              if (audioRef.current && isUnlockingAudioRef.current) {
                audioRef.current.pause();
                audioRef.current.removeAttribute('src');
                audioRef.current.load();
              }
              isUnlockingAudioRef.current = false;
            })
            .catch(() => {
              isUnlockingAudioRef.current = false;
            });
        } else {
          isUnlockingAudioRef.current = false;
        }
      } catch {
        isUnlockingAudioRef.current = false;
      }
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    if (ytPlayerRef.current && ytReady) {
      try {
        ytPlayerRef.current.stopVideo();
      } catch {
        // ignore
      }
    }
    shouldAutoPlayRef.current = true;
    setSelectedSong(song);
    setView('song');
    setYtVideoId('');
    setAudioSrc('');
    setAudioStatus('downloading');
    setAudioStatusText('Мусиқӣ ҷустуҷӯ шуда истодааст...');
    setCustomAudioName('');
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(song.durationSec || 180);
    setActiveLineIndex(-1);
    setLyrics([]);
    setLyricsError('');
    setTranslationError('');
    setIsLoadingLyrics(true);
    setIsApproxSync(false);
    setAutoScroll(true);
    window.scrollTo({ top: 0, behavior: 'auto' });

    // 1. Resolve full song via YouTube IFrame (cached in user's own browser localStorage), fallback to previewUrl
    (async () => {
      const ytCacheKey = `lyrics_studio_yt_v1_${song.id}`;
      try {
        const cachedVid = localStorage.getItem(ytCacheKey);
        if (cachedVid) {
          if (jobId !== activeJobIdRef.current) return;
          setYtVideoId(cachedVid);
          setAudioStatus('ready');
          setAudioStatusText('Аз хотираи браузер');
          return;
        }
      } catch {
        // ignore
      }

      try {
        const ytQuery = `${song.artist} - ${song.title} official audio`;
        const ytRes = await fetch(`/api/yt-search?q=${encodeURIComponent(ytQuery)}`);
        if (jobId !== activeJobIdRef.current) return;

        if (ytRes.ok) {
          const ytData = await ytRes.json();
          if (ytData.videoId) {
            try {
              localStorage.setItem(ytCacheKey, ytData.videoId);
            } catch {
              // ignore
            }
            setYtVideoId(ytData.videoId);
            setAudioStatus('ready');
            setAudioStatusText('');
            return;
          }
        }
        throw new Error('YT_NOT_FOUND');
      } catch {
        if (jobId !== activeJobIdRef.current) return;
        setAudioStatus('error');
        setAudioStatusText('Пешнамоиши 30с');
        if (song.previewUrl) {
          setAudioSrc(song.previewUrl);
        }
      }
    })();

    // 2. Check full lyrics + translation cache first (localStorage + disk)
    const fullCacheKey = `${FULL_CACHE_PREFIX}${song.id}`;
    try {
      let fullCached = null;
      try {
        const localFull = localStorage.getItem(fullCacheKey);
        if (localFull) fullCached = JSON.parse(localFull);
      } catch {
        // ignore
      }

      if (!fullCached) {
        try {
          const diskRes = await fetch(`/api/lyrics-cache?id=${encodeURIComponent(song.id)}`);
          if (diskRes.ok) {
            const diskJson = await diskRes.json();
            if (diskJson.exists && diskJson.data) {
              fullCached = diskJson.data;
              try {
                localStorage.setItem(fullCacheKey, JSON.stringify(fullCached));
              } catch {
                // ignore
              }
            }
          }
        } catch {
          // ignore
        }
      }

      if (jobId !== activeJobIdRef.current) return;

      if (
        fullCached &&
        Array.isArray(fullCached.lines) &&
        fullCached.lines.length > 0 &&
        fullCached.lines.every((l) => l.translation || fullCached.isAlreadyTajik)
      ) {
        setIsAlreadyTajik(Boolean(fullCached.isAlreadyTajik));
        setIsApproxSync(Boolean(fullCached.isApproxSync));
        setLyrics(fullCached.lines.map((l) => ({ ...l, isTranslating: false })));
        setTranslationProgress({
          done: fullCached.lines.length,
          total: fullCached.lines.length,
        });
        setIsLoadingLyrics(false);
        return;
      }
    } catch {
      // ignore full cache errors and proceed to fetch
    }

    try {
      const lrcParams = new URLSearchParams({
        track_name: song.title,
        artist_name: song.artist,
      });
      if (song.album) lrcParams.append('album_name', song.album);
      if (song.durationSec) lrcParams.append('duration', String(song.durationSec));

      let lrcData = null;
      const getRes = await fetch(`https://lrclib.net/api/get?${lrcParams.toString()}`);
      if (getRes.ok) {
        lrcData = await getRes.json();
      } else {
        const searchParams = new URLSearchParams({
          track_name: song.title,
          artist_name: song.artist,
        });
        const searchRes = await fetch(`https://lrclib.net/api/search?${searchParams.toString()}`);
        if (searchRes.ok) {
          const list = await searchRes.json();
          if (Array.isArray(list) && list.length > 0) {
            lrcData = list.find((x) => x.syncedLyrics) || list[0];
          }
        }
      }

      if (jobId !== activeJobIdRef.current) return;

      if (!lrcData || (!lrcData.syncedLyrics && !lrcData.plainLyrics)) {
        setLyricsError('Матн мавҷуд нест');
        setIsLoadingLyrics(false);
        return;
      }

      let parsedLines = [];
      let approx = false;

      if (lrcData.syncedLyrics) {
        parsedLines = parseLRC(lrcData.syncedLyrics, song.durationSec);
      } else if (lrcData.plainLyrics) {
        parsedLines = estimateTimestamps(lrcData.plainLyrics, song.durationSec);
        approx = true;
      }

      if (parsedLines.length === 0) {
        setLyricsError('Матн мавҷуд нест');
        setIsLoadingLyrics(false);
        return;
      }

      const tajikDetected = isTajikScript(parsedLines);
      setIsAlreadyTajik(tajikDetected);
      setIsApproxSync(approx);
      setIsLoadingLyrics(false);

      // Check local cache first so each song is translated only once
      const cacheKey = `${TRANSLATION_CACHE_PREFIX}${song.id}`;
      let cachedItems = null;
      try {
        const rawCache = localStorage.getItem(cacheKey);
        if (rawCache) {
          const parsedCache = JSON.parse(rawCache);
          if (Array.isArray(parsedCache) && parsedCache.length === parsedLines.length) {
            cachedItems = parsedCache;
          }
        }
      } catch {
        // ignore cache read error
      }

      if (cachedItems) {
        const hydrated = parsedLines.map((line, idx) => ({
          ...line,
          pronunciation: cachedItems[idx]?.p || '',
          translation: cachedItems[idx]?.t || '',
          isTranslating: false,
        }));
        setLyrics(hydrated);
        setTranslationProgress({ done: parsedLines.length, total: parsedLines.length });
        return;
      }

      const workingLines = parsedLines.map((l) => ({ ...l, isTranslating: true }));
      setLyrics(workingLines);
      setTranslationProgress({ done: 0, total: workingLines.length });

      // Deduplicate repeated lines (chorus/refrain) so we send far fewer lines & requests
      const uniqueMap = new Map();
      const uniqueTexts = [];
      workingLines.forEach((line, idx) => {
        const key = line.original.trim();
        if (!uniqueMap.has(key)) {
          uniqueMap.set(key, []);
          uniqueTexts.push(key);
        }
        uniqueMap.get(key).push(idx);
      });

      const BATCH_SIZE = 120; // Send entire song in 1 request (or 2 for very long songs)
      const accumulatedResults = new Array(workingLines.length).fill(null);
      let translatedCount = 0;

      for (let start = 0; start < uniqueTexts.length; start += BATCH_SIZE) {
        if (jobId !== activeJobIdRef.current) return;

        const batchTexts = uniqueTexts.slice(start, start + BATCH_SIZE);

        try {
          const translatedBatch = await fetchBatchTranslationWithRetry(batchTexts, tajikDetected);
          if (jobId !== activeJobIdRef.current) return;

          const updatedIndices = new Set();
          for (let i = 0; i < batchTexts.length; i++) {
            const textKey = batchTexts[i];
            const item = translatedBatch[i] || { p: '', t: '' };
            const resObj = {
              p: tajikDetected ? '' : item.p || '',
              t: item.t || '',
            };
            const targetIndices = uniqueMap.get(textKey) || [];
            for (const gIdx of targetIndices) {
              accumulatedResults[gIdx] = resObj;
              updatedIndices.add(gIdx);
            }
          }
          translatedCount += updatedIndices.size;

          setLyrics((prev) =>
            prev.map((line, idx) => {
              if (updatedIndices.has(idx)) {
                const res = accumulatedResults[idx];
                return {
                  ...line,
                  pronunciation: res?.p || '',
                  translation: res?.t || '',
                  isTranslating: false,
                };
              }
              return line;
            })
          );

          setTranslationProgress({
            done: Math.min(translatedCount, workingLines.length),
            total: workingLines.length,
          });
        } catch (err) {
          if (jobId !== activeJobIdRef.current) return;
          if (err && err.message === 'API_KEY_MISSING') {
            setTranslationError('Калиди API ворид нашудааст. Тугмаи калидро дар боло пахш кунед.');
          } else {
            setTranslationError('Ҳангоми тарҷумаи баъзе сатрҳо хатогӣ рӯй дод.');
          }
          const failedIndices = new Set();
          for (const textKey of batchTexts) {
            for (const gIdx of uniqueMap.get(textKey) || []) {
              failedIndices.add(gIdx);
            }
          }
          setLyrics((prev) =>
            prev.map((line, idx) =>
              failedIndices.has(idx) ? { ...line, isTranslating: false } : line
            )
          );
        }
      }

      if (
        jobId === activeJobIdRef.current &&
        accumulatedResults.every((item) => item !== null)
      ) {
        try {
          localStorage.setItem(cacheKey, JSON.stringify(accumulatedResults));
          const finalLines = workingLines.map((line, idx) => ({
            ...line,
            pronunciation: accumulatedResults[idx]?.p || '',
            translation: accumulatedResults[idx]?.t || '',
            isTranslating: false,
          }));
          const fullPayload = {
            id: song.id,
            isAlreadyTajik: tajikDetected,
            isApproxSync: approx,
            lines: finalLines,
          };
          localStorage.setItem(fullCacheKey, JSON.stringify(fullPayload));
          fetch('/api/lyrics-cache', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fullPayload),
          }).catch(() => {});
        } catch {
          // ignore quota error
        }
      }
    } catch {
      if (jobId !== activeJobIdRef.current) return;
      setLyricsError('Матн мавҷуд нест');
      setIsLoadingLyrics(false);
    }
  }, []);

  // Sync clock helper (used by both rAF while playing and timeupdate/seek)
  const syncClock = useCallback(() => {
    let t = 0;
    if (ytVideoId && ytPlayerRef.current?.getCurrentTime) {
      t = ytPlayerRef.current.getCurrentTime() || 0;
      const dur = ytPlayerRef.current.getDuration?.();
      if (dur && dur > 0) setDuration(dur);
    } else if (audioRef.current && audioSrc) {
      t = audioRef.current.currentTime || 0;
    } else {
      return;
    }
    setCurrentTime(t);
    const idx = findActiveLineIndex(lyrics, t);
    setActiveLineIndex((prev) => (prev !== idx ? idx : prev));
  }, [lyrics, ytVideoId, audioSrc]);

  // High-precision requestAnimationFrame loop while playing for smooth word-by-word reveal
  useEffect(() => {
    if (!isPlaying) {
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
      return;
    }

    const tick = () => {
      syncClock();
      rafIdRef.current = requestAnimationFrame(tick);
    };
    rafIdRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafIdRef.current) cancelAnimationFrame(rafIdRef.current);
    };
  }, [isPlaying, syncClock]);

  // Detect manual user scroll -> pause auto-scroll for 3 seconds, then resume
  const handleManualScrollIntent = useCallback(() => {
    if (isProgrammaticScrollRef.current) return;
    setAutoScroll(false);
    if (manualScrollTimerRef.current) {
      clearTimeout(manualScrollTimerRef.current);
    }
    manualScrollTimerRef.current = window.setTimeout(() => {
      setAutoScroll(true);
    }, 3000);
  }, []);

  useEffect(() => {
    if (view !== 'song') return;
    window.addEventListener('wheel', handleManualScrollIntent, { passive: true });
    window.addEventListener('touchmove', handleManualScrollIntent, { passive: true });
    return () => {
      window.removeEventListener('wheel', handleManualScrollIntent);
      window.removeEventListener('touchmove', handleManualScrollIntent);
      if (manualScrollTimerRef.current) clearTimeout(manualScrollTimerRef.current);
    };
  }, [view, handleManualScrollIntent]);

  // Smoothly scroll so active line sits at ~37% of the viewport height
  useEffect(() => {
    if (view !== 'song' || !autoScroll || activeLineIndex < 0) return;
    const el = lineRefs.current[activeLineIndex];
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const targetViewportY = window.innerHeight * 0.37;
    const targetScrollY = window.scrollY + rect.top - targetViewportY;

    isProgrammaticScrollRef.current = true;
    window.scrollTo({
      top: Math.max(0, targetScrollY),
      behavior: reducedMotion ? 'auto' : 'smooth',
    });

    const releaseTimer = window.setTimeout(() => {
      isProgrammaticScrollRef.current = false;
    }, 550);
    return () => clearTimeout(releaseTimer);
  }, [activeLineIndex, autoScroll, view, reducedMotion]);

  // Play / Pause toggle
  const togglePlayPause = () => {
    if (ytVideoId && ytPlayerRef.current && ytReady) {
      if (isPlaying) {
        ytPlayerRef.current.pauseVideo();
        setIsPlaying(false);
      } else {
        ytPlayerRef.current.playVideo();
        setIsPlaying(true);
      }
      return;
    }
    const audio = audioRef.current;
    if (!audio || !audioSrc) return;
    if (audio.paused) {
      audio.play().catch(() => setIsPlaying(false));
      setIsPlaying(true);
    } else {
      audio.pause();
      setIsPlaying(false);
    }
  };

  // Tap a lyric line to seek audio directly to it
  const handleLineClick = useCallback(
    (line, idx) => {
      setActiveLineIndex(idx);
      setAutoScroll(true);
      if (manualScrollTimerRef.current) {
        clearTimeout(manualScrollTimerRef.current);
      }
      if (ytVideoId && ytPlayerRef.current && ytReady) {
        ytPlayerRef.current.seekTo(line.time, true);
        ytPlayerRef.current.playVideo();
        setCurrentTime(line.time);
        setIsPlaying(true);
        return;
      }
      const audio = audioRef.current;
      if (audio && audioSrc) {
        const maxSeek =
          Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 30;
        if (line.time <= maxSeek) {
          audio.currentTime = line.time;
          setCurrentTime(line.time);
          if (audio.paused) {
            audio.play().catch(() => {});
            setIsPlaying(true);
          }
        }
      }
    },
    [audioSrc, ytVideoId, ytReady]
  );

  // Upload user's local audio file to sync with full lyrics
  const handleAudioUpload = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (ytPlayerRef.current && ytReady) {
      try {
        ytPlayerRef.current.stopVideo();
      } catch {
        // ignore
      }
    }
    setYtVideoId('');
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
    }
    const url = URL.createObjectURL(file);
    objectUrlRef.current = url;
    setAudioSrc(url);
    setCustomAudioName(file.name);
    setCurrentTime(0);
    setActiveLineIndex(-1);
    setIsPlaying(false);
  };

  // Back to search view
  const handleBackToSearch = () => {
    activeJobIdRef.current++;
    shouldAutoPlayRef.current = false;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
      audioRef.current.currentTime = 0;
      // Unlock HTML5 audio on mobile browsers (iOS Safari / Android Chrome) inside user tap
      try {
        isUnlockingAudioRef.current = true;
        audioRef.current.src =
          'data:audio/wav;base64,UklGRigAAABXQVZFZm10IBIAAAABAAEARKwAAIhYAQACABAAAABkYXRhAgAAAAEA';
        const unlockPromise = audioRef.current.play();
        if (unlockPromise && typeof unlockPromise.then === 'function') {
          unlockPromise
            .then(() => {
              if (audioRef.current && isUnlockingAudioRef.current) {
                audioRef.current.pause();
                audioRef.current.removeAttribute('src');
                audioRef.current.load();
              }
              isUnlockingAudioRef.current = false;
            })
            .catch(() => {
              isUnlockingAudioRef.current = false;
            });
        } else {
          isUnlockingAudioRef.current = false;
        }
      } catch {
        isUnlockingAudioRef.current = false;
      }
    }
    setAudioSrc('');
    setIsPlaying(false);
    setView('search');
  };

  const registerLineRef = useCallback((idx, el) => {
    lineRefs.current[idx] = el;
  }, []);

  // Compute active line progress [0..1] for word-by-word reveal
  const activeLineProgress = useMemo(() => {
    if (activeLineIndex < 0 || !lyrics[activeLineIndex]) return 0;
    const line = lyrics[activeLineIndex];
    // Cap the fill time by a natural singing pace, so a long instrumental
    // gap after the line does not make the words crawl.
    const wordCount = String(line.original || '').trim().split(/\s+/).filter(Boolean).length;
    const singDur = Math.max(1.4, wordCount * 0.6 + 0.8);
    const lineDur = Math.max(Math.min(line.endTime - line.time, singDur), 0.35);
    return Math.min(1, Math.max(0, (currentTime - line.time) / lineDur));
  }, [activeLineIndex, lyrics, currentTime]);

  const origEmph = emphasis.includes('original');
  const pronEmph = emphasis.includes('pronunciation');
  const transEmph = emphasis.includes('translation');

  const emphasisOptions = useMemo(
    () => [
      { id: 'original', label: 'Аслӣ', dotClass: 'bg-white' },
      ...(!isAlreadyTajik
        ? [{ id: 'pronunciation', label: 'Талаффуз', dotClass: 'bg-sky-400' }]
        : []),
      { id: 'translation', label: 'Тарҷума', dotClass: 'bg-amber-400' },
    ],
    [isAlreadyTajik]
  );

  const quickSuggestions = [
    'Imagine Dragons Believer',
    'Adele Hello',
    'Ed Sheeran Shape of You',
    'Coldplay Yellow',
  ];

  // Glass helper style generator (iOS 26 Liquid Glass recipe)
  const getLiquidGlassStyle = (extraTint = false) => {
    if (reduceTransparency) {
      return {
        background: darkMode ? 'rgba(15, 18, 26, 0.96)' : 'rgba(255, 255, 255, 0.96)',
        borderColor: darkMode ? 'rgba(255, 255, 255, 0.25)' : 'rgba(15, 23, 42, 0.2)',
        boxShadow: '0 12px 36px rgba(0, 0, 0, 0.35)',
      };
    }
    return {
      background: darkMode
        ? extraTint
          ? `linear-gradient(135deg, ${coverColors[0]}40, rgba(255,255,255,0.08) 55%, ${coverColors[1]}35)`
          : 'rgba(255, 255, 255, 0.08)'
        : extraTint
        ? `linear-gradient(135deg, rgba(255,255,255,0.82), rgba(255,255,255,0.68))`
        : 'rgba(255, 255, 255, 0.72)',
      WebkitBackdropFilter: 'blur(24px) saturate(180%)',
      backdropFilter: 'blur(24px) saturate(180%)',
      borderColor: darkMode ? 'rgba(255, 255, 255, 0.18)' : 'rgba(15, 23, 42, 0.12)',
      boxShadow: darkMode
        ? '0 20px 50px rgba(0, 0, 0, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.35)'
        : '0 18px 40px rgba(15, 23, 42, 0.12), inset 0 1px 0 rgba(255, 255, 255, 0.95)',
    };
  };

  return (
    <div
      className={`relative min-h-screen overflow-x-hidden transition-colors duration-500 ${
        darkMode ? 'bg-[#090a0f] text-white' : 'bg-slate-100 text-slate-950'
      }`}
    >
      {/* Inline Keyframes & Liquid Glass Micro-interaction CSS */}
      <style>{`
        @keyframes spinSlow {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        @keyframes gradientDrift {
          0%, 100% { transform: scale(1.15) translate3d(0%, 0%, 0); }
          50% { transform: scale(1.25) translate3d(-3%, 2%, 0); }
        }
        .animate-spin-slow {
          animation: spinSlow 18s linear infinite;
        }
        .animate-gradient-drift {
          animation: gradientDrift 16s ease-in-out infinite;
        }
        .liquid-press {
          transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1), box-shadow 200ms ease, background 200ms ease;
        }
        .liquid-press:active {
          transform: scale(0.97);
          box-shadow: 0 10px 28px rgba(0, 0, 0, 0.35), inset 0 1px 0 rgba(255, 255, 255, 0.65) !important;
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-spin-slow, .animate-gradient-drift {
            animation: none !important;
          }
        }
      `}</style>

      {/* Progressive Enhancement SVG Filter for Liquid Glass Refraction */}
      <svg className="hidden" aria-hidden="true">
        <defs>
          <filter id="liquid-glass-refract">
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.012"
              numOctaves="2"
              result="noise"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="noise"
              scale="3"
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>

      {/* Hidden YouTube IFrame Player (24/7 full-song cloud audio) */}
      <div className="fixed -left-[9999px] -top-[9999px] w-px h-px overflow-hidden pointer-events-none opacity-0" aria-hidden="true">
        <div ref={ytContainerRef} />
      </div>

      {/* Hidden HTML5 Audio Element */}
      <audio
        ref={audioRef}
        src={audioSrc || undefined}
        playsInline
        muted={isMuted}
        onCanPlay={() => {
          if (isUnlockingAudioRef.current) return;
          if (shouldAutoPlayRef.current && audioRef.current && audioSrc) {
            shouldAutoPlayRef.current = false;
            audioRef.current.play().catch(() => {});
          }
        }}
        onTimeUpdate={() => {
          if (!isUnlockingAudioRef.current) syncClock();
        }}
        onLoadedMetadata={(e) => {
          if (!isUnlockingAudioRef.current && audioSrc) {
            setDuration(e.currentTarget.duration || 30);
          }
        }}
        onEnded={() => {
          if (!isUnlockingAudioRef.current) setIsPlaying(false);
        }}
        onPlay={() => {
          if (!isUnlockingAudioRef.current) setIsPlaying(true);
        }}
        onPause={() => {
          if (!isUnlockingAudioRef.current) setIsPlaying(false);
        }}
      />

      {/* ====================================================================
          IMMERSIVE FULL-SCREEN COVER ART & DOMINANT GRADIENT BACKGROUND
         ==================================================================== */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        {view === 'song' && selectedSong?.artwork ? (
          <>
            <img
              src={selectedSong.artwork}
              alt=""
              aria-hidden="true"
              style={{
                transform: 'scale(1.3)',
                filter: darkMode
                  ? 'blur(80px) brightness(0.45) saturate(140%)'
                  : 'blur(80px) brightness(1.05) opacity(0.32)',
              }}
              className="w-full h-full object-cover transition-opacity duration-700"
            />
            <div
              style={{
                background: darkMode
                  ? `radial-gradient(circle at 20% 20%, ${coverColors[0]}88 0%, transparent 55%), radial-gradient(circle at 80% 75%, ${coverColors[1]}88 0%, #07080d 85%)`
                  : `radial-gradient(circle at 20% 20%, ${coverColors[0]}33 0%, transparent 60%), radial-gradient(circle at 80% 75%, ${coverColors[1]}33 0%, rgba(248,250,252,0.92) 85%)`,
              }}
              className="absolute inset-0 animate-gradient-drift"
            />
          </>
        ) : (
          <div
            style={{
              background: darkMode
                ? 'radial-gradient(circle at 25% 15%, #1e1b4b 0%, #111827 48%, #07080d 100%)'
                : 'radial-gradient(circle at 25% 15%, #e0e7ff 0%, #f1f5f9 55%, #f8fafc 100%)',
            }}
            className="w-full h-full"
          />
        )}
      </div>

      {/* Offline Banner */}
      {isOffline && (
        <div className="relative z-40 bg-amber-600/95 backdrop-blur-md text-white text-xs sm:text-sm py-2 px-4 text-center font-medium flex items-center justify-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>Шумо офлайн ҳастед. Танҳо сурудҳои қаблан захирашуда дастрасанд.</span>
        </div>
      )}

      {/* ====================================================================
          TOP FLOATING HEADER (MINIMAL & CLEAN)
         ==================================================================== */}
      <header className="sticky top-0 z-30 pt-3 px-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            {view === 'song' && (
              <button
                onClick={handleBackToSearch}
                style={getLiquidGlassStyle(true)}
                className={`liquid-press w-11 h-11 rounded-full border flex items-center justify-center ${
                  darkMode ? 'text-white' : 'text-slate-900'
                }`}
                aria-label="Бозгашт ба ҷустуҷӯ"
                title="Бозгашт"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            )}

            <button
              onClick={handleBackToSearch}
              style={getLiquidGlassStyle(view === 'song')}
              className="liquid-press min-h-[44px] px-4 py-2 rounded-full border flex items-center gap-2.5 text-left focus:outline-none"
            >
              <div className="w-7 h-7 rounded-full bg-gradient-to-br from-emerald-400 to-teal-600 flex items-center justify-center text-white shadow-md">
                <Languages className="w-4 h-4" />
              </div>
              <span className="font-bold text-sm sm:text-base tracking-tight">
                Lyrics Studio
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* Status pills on song page */}
            {view === 'song' && isApproxSync && (
              <span
                style={getLiquidGlassStyle(false)}
                className="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-full border text-amber-300"
                title="Вақтҳо тахминан аз рӯи дарозии сатр ҳисоб шудаанд"
              >
                <Clock className="w-3.5 h-3.5" /> Ҳамоҳангсозии тахминӣ
              </span>
            )}

            {view === 'song' &&
              translationProgress.total > 0 &&
              translationProgress.done < translationProgress.total && (
                <span
                  style={getLiquidGlassStyle(false)}
                  className="inline-flex items-center gap-1.5 text-xs font-medium px-3.5 py-2 rounded-full border text-sky-300"
                >
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>
                    {translationProgress.done}/{translationProgress.total}
                  </span>
                </span>
              )}

            {/* API Key Button */}
            <button
              onClick={() => setShowApiKeyModal(true)}
              style={getLiquidGlassStyle(view === 'song')}
              className={`liquid-press h-11 px-3.5 rounded-full border flex items-center gap-1.5 text-xs font-semibold ${
                hasApiKey
                  ? 'text-emerald-400'
                  : darkMode
                  ? 'text-amber-300'
                  : 'text-amber-700'
              }`}
              aria-label="Калиди Gemini API"
              title="Танзими калиди Gemini API"
            >
              <Key className="w-4 h-4" />
              <span className="hidden sm:inline">
                {hasApiKey ? 'API фаъол' : 'Калиди API'}
              </span>
            </button>

            {/* Theme Toggle Button */}
            <button
              onClick={() => setDarkMode((d) => !d)}
              style={getLiquidGlassStyle(view === 'song')}
              className={`liquid-press w-11 h-11 rounded-full border flex items-center justify-center ${
                darkMode ? 'text-amber-300' : 'text-slate-800'
              }`}
              aria-label="Тағйири мавзӯъ"
              title={darkMode ? 'Ҳолати рӯшноӣ' : 'Ҳолати торик'}
            >
              {darkMode ? <Sun className="w-5 h-5" /> : <Moon className="w-5 h-5" />}
            </button>
          </div>
        </div>
      </header>

      {/* ====================================================================
          VIEW 1: CENTERED HERO SEARCH & RESULTS GRID
         ==================================================================== */}
      {view === 'search' && (
        <main className="relative z-10 max-w-5xl mx-auto px-4 pt-10 pb-20 sm:pt-16">
          {/* Centered Hero */}
          <div className="text-center max-w-2xl mx-auto mb-10 sm:mb-12">
            <h1 className="text-3xl sm:text-5xl font-extrabold tracking-tight mb-3 bg-gradient-to-b from-white to-white/75 bg-clip-text text-transparent dark:from-white dark:to-white/70">
              {darkMode ? (
                'Суруди дӯстдоштаатонро ёбед'
              ) : (
                <span className="text-slate-950">Суруди дӯстдоштаатонро ёбед</span>
              )}
            </h1>
            <p
              className={`text-sm sm:text-base mb-8 ${
                darkMode ? 'text-white/65' : 'text-slate-600'
              }`}
            >
              Матни аслӣ, талаффуз бо кириллии тоҷикӣ ва тарҷумаи ҳамзамон бо мусиқӣ
            </p>

            {/* Large Liquid Glass Search Field */}
            <form
              onSubmit={handleSearch}
              style={getLiquidGlassStyle(false)}
              className="group relative flex items-center rounded-full border p-1.5 transition-all duration-300 focus-within:ring-2 focus-within:ring-emerald-400/60 focus-within:shadow-[0_0_40px_rgba(16,185,129,0.25)]"
            >
              <Search
                className={`w-5 h-5 ml-4 shrink-0 pointer-events-none ${
                  darkMode ? 'text-white/50' : 'text-slate-500'
                }`}
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Номи суруд ё сарояндаро нависед..."
                className={`w-full px-3.5 py-3 bg-transparent text-base sm:text-lg focus:outline-none ${
                  darkMode
                    ? 'text-white placeholder-white/40'
                    : 'text-slate-950 placeholder-slate-400'
                }`}
              />
              <button
                type="submit"
                disabled={isSearching || !query.trim()}
                className="liquid-press min-h-[46px] px-6 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-45 text-white font-bold text-sm sm:text-base shadow-lg shadow-emerald-500/25 shrink-0"
              >
                {isSearching ? 'Ҷустуҷӯ...' : 'Ҷустуҷӯ'}
              </button>
            </form>

            {/* Quick Search Suggestions */}
            {!hasSearched && (
              <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
                <span
                  className={`text-xs ${
                    darkMode ? 'text-white/45' : 'text-slate-500'
                  }`}
                >
                  Намунаҳо:
                </span>
                {quickSuggestions.map((item) => (
                  <button
                    key={item}
                    type="button"
                    onClick={() => {
                      setQuery(item);
                      handleSearch(null, item);
                    }}
                    style={getLiquidGlassStyle(false)}
                    className={`liquid-press min-h-[36px] text-xs px-3.5 py-1.5 rounded-full border ${
                      darkMode
                        ? 'text-white/80 hover:text-white'
                        : 'text-slate-700 hover:text-slate-950'
                    }`}
                  >
                    {item}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Smooth Loading Skeletons */}
          {isSearching && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6">
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className={`rounded-3xl p-3 animate-pulse ${
                    darkMode ? 'bg-white/[0.04]' : 'bg-white/70'
                  }`}
                >
                  <div
                    className={`aspect-square w-full rounded-2xl mb-3 ${
                      darkMode ? 'bg-white/10' : 'bg-slate-200'
                    }`}
                  />
                  <div
                    className={`h-4 rounded-full w-3/4 mb-2 ${
                      darkMode ? 'bg-white/10' : 'bg-slate-200'
                    }`}
                  />
                  <div
                    className={`h-3 rounded-full w-1/2 ${
                      darkMode ? 'bg-white/10' : 'bg-slate-200'
                    }`}
                  />
                </div>
              ))}
            </div>
          )}

          {/* Error / Empty State */}
          {!isSearching && searchError && (
            <div
              style={getLiquidGlassStyle(false)}
              className="max-w-md mx-auto text-center p-8 rounded-3xl border"
            >
              <AlertCircle className="w-10 h-10 text-amber-400 mx-auto mb-3" />
              <p className="font-bold text-lg mb-1">{searchError}</p>
              <p
                className={`text-sm ${
                  darkMode ? 'text-white/60' : 'text-slate-600'
                }`}
              >
                Лутфан номи дигари суруд ё сарояндаро санҷед.
              </p>
            </div>
          )}

          {/* Result Cards with Big Cover Art & Hover Lift */}
          {!isSearching && searchResults.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 sm:gap-6">
              {searchResults.map((song) => (
                <button
                  key={song.id}
                  onClick={() => loadSongAndLyrics(song)}
                  className={`group text-left rounded-3xl p-3 transition-all duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] hover:-translate-y-1 active:scale-[0.98] ${
                    darkMode
                      ? 'bg-white/[0.04] hover:bg-white/[0.09]'
                      : 'bg-white/80 hover:bg-white shadow-sm hover:shadow-xl'
                  }`}
                >
                  <div className="relative aspect-square w-full rounded-2xl overflow-hidden mb-3 bg-slate-800 shadow-lg">
                    {song.artwork ? (
                      <img
                        src={song.artwork}
                        alt={song.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-500"
                        loading="lazy"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-white/40">
                        <Music className="w-10 h-10" />
                      </div>
                    )}
                    <div className="absolute inset-0 bg-black/30 opacity-0 group-hover:opacity-100 transition-opacity duration-300 flex items-center justify-center">
                      <div className="w-12 h-12 rounded-full bg-white/95 text-slate-950 flex items-center justify-center shadow-xl">
                        <Play className="w-5 h-5 fill-slate-950 ml-0.5" />
                      </div>
                    </div>
                    {song.previewUrl && (
                      <span className="absolute bottom-2 right-2 text-[10px] font-bold px-2 py-0.5 rounded-full bg-black/65 text-white backdrop-blur-md">
                        30с
                      </span>
                    )}
                  </div>

                  <h3 className="font-bold text-sm sm:text-base truncate px-1">
                    {song.title}
                  </h3>
                  <p
                    className={`text-xs sm:text-sm truncate px-1 mt-0.5 ${
                      darkMode ? 'text-white/60' : 'text-slate-600'
                    }`}
                  >
                    {song.artist}
                  </p>
                </button>
              ))}
            </div>
          )}
        </main>
      )}

      {/* ====================================================================
          VIEW 2: IMMERSIVE LYRICS EXPERIENCE + FLOATING LIQUID GLASS DOCK
         ==================================================================== */}
      {view === 'song' && selectedSong && (
        <>
          {/* Free-Floating Lyrics Canvas (No boxed cards around lyrics) */}
          <main className="relative z-10 max-w-3xl mx-auto px-4 sm:px-6 pt-8 pb-64">
            {/* Song Title Intro Header */}
            <div className="mb-10 sm:mb-14 px-2 sm:px-4">
              <h1 className="text-2xl sm:text-4xl font-extrabold tracking-tight">
                {selectedSong.title}
              </h1>
              <p
                className={`text-sm sm:text-lg mt-1 font-medium ${
                  darkMode ? 'text-white/65' : 'text-slate-700'
                }`}
              >
                {selectedSong.artist}
              </p>
              {!customAudioName && selectedSong.previewUrl && lyrics.length > 0 && (
                <p
                  className={`text-xs mt-3 ${
                    darkMode ? 'text-white/50' : 'text-slate-600'
                  }`}
                >
                  Пешнамоиши 30-сониягӣ фаъол аст. Барои ҳамоҳангсозии пурраи суруд, файли аудиои худро бор кунед.
                </p>
              )}
            </div>

            {/* Loading Lyrics Skeleton */}
            {isLoadingLyrics && (
              <div className="space-y-8 px-2 sm:px-4">
                {Array.from({ length: 6 }).map((_, idx) => (
                  <div key={idx} className="animate-pulse space-y-3">
                    <div
                      className={`h-8 rounded-full w-3/4 ${
                        darkMode ? 'bg-white/10' : 'bg-slate-900/10'
                      }`}
                    />
                    <div
                      className={`h-5 rounded-full w-1/2 ${
                        darkMode ? 'bg-white/10' : 'bg-slate-900/10'
                      }`}
                    />
                    <div
                      className={`h-5 rounded-full w-2/3 ${
                        darkMode ? 'bg-white/10' : 'bg-slate-900/10'
                      }`}
                    />
                  </div>
                ))}
              </div>
            )}

            {/* No Lyrics Error State */}
            {!isLoadingLyrics && lyricsError && (
              <div
                style={getLiquidGlassStyle(true)}
                className="max-w-md mx-auto text-center p-10 rounded-3xl border mt-8"
              >
                <AlertCircle className="w-12 h-12 text-amber-400 mx-auto mb-3" />
                <h3 className="font-bold text-xl mb-2">{lyricsError}</h3>
                <p
                  className={`text-sm mb-6 ${
                    darkMode ? 'text-white/65' : 'text-slate-600'
                  }`}
                >
                  Барои ин суруд матни ҳамоҳангшуда дар пойгоҳ ёфт нашуд.
                </p>
                <button
                  onClick={handleBackToSearch}
                  className="liquid-press min-h-[44px] px-6 py-2.5 rounded-full bg-gradient-to-r from-emerald-500 to-teal-500 text-white font-semibold text-sm shadow-lg"
                >
                  Ҷустуҷӯи суруди дигар
                </button>
              </div>
            )}

            {/* Translation Warning Banner */}
            {translationError && (
              <div className="mb-6 mx-2 sm:mx-4 p-3.5 rounded-2xl bg-amber-500/20 text-amber-200 text-xs flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{translationError}</span>
              </div>
            )}

            {/* Free-Floating Synchronized Lyrics List */}
            {!isLoadingLyrics && !lyricsError && lyrics.length > 0 && (
              <div className="space-y-4 sm:space-y-6">
                {lyrics.map((line, idx) => {
                  const status =
                    activeLineIndex < 0
                      ? 'future'
                      : idx < activeLineIndex
                      ? 'past'
                      : idx === activeLineIndex
                      ? 'active'
                      : 'future';
                  const distance =
                    activeLineIndex < 0 ? idx : Math.abs(idx - activeLineIndex);

                  return (
                    <LyricLineItem
                      key={line.id}
                      line={line}
                      index={idx}
                      status={status}
                      distance={distance}
                      lineProgress={status === 'active' ? activeLineProgress : 0}
                      origEmph={origEmph}
                      pronEmph={pronEmph}
                      transEmph={transEmph}
                      isAlreadyTajik={isAlreadyTajik}
                      darkMode={darkMode}
                      reducedMotion={reducedMotion}
                      onSelect={handleLineClick}
                      registerRef={registerLineRef}
                    />
                  );
                })}
              </div>
            )}
          </main>

          {/* ================================================================
              BOTTOM FLOATING DOCK: LIQUID GLASS EMPHASIS PILL + PLAYER BAR
             ================================================================ */}
          <div
            className="fixed bottom-0 inset-x-0 z-30 pointer-events-none px-3 sm:px-6 pt-4"
            style={{ paddingBottom: 'max(0.85rem, env(safe-area-inset-bottom))' }}
          >
            <div className="max-w-3xl mx-auto flex flex-col items-center gap-2.5">
              {/* Row above player: Sleek Liquid Glass Segmented Control + Re-center Pill */}
              <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
                <LiquidGlassSegmentedControl
                  options={emphasisOptions}
                  selected={emphasis}
                  onToggle={toggleEmphasis}
                  darkMode={darkMode}
                  reduceTransparency={reduceTransparency}
                  tintColor={coverColors[0]}
                />

                {!autoScroll && lyrics.length > 0 && (
                  <button
                    onClick={() => setAutoScroll(true)}
                    style={getLiquidGlassStyle(true)}
                    className={`liquid-press min-h-[44px] px-4 rounded-full border text-xs font-semibold flex items-center gap-1.5 ${
                      darkMode ? 'text-white' : 'text-slate-900'
                    }`}
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>Марказонидан</span>
                  </button>
                )}
              </div>

              {/* Main Liquid Glass Floating Player Bar */}
              <div
                style={{
                  ...getLiquidGlassStyle(true),
                  filter:
                    !reduceTransparency && !reducedMotion
                      ? 'url(#liquid-glass-refract)'
                      : undefined,
                }}
                className="pointer-events-auto w-full rounded-[28px] sm:rounded-[32px] border px-3.5 py-3 sm:px-5 sm:py-3.5 transition-all duration-300"
              >
                {/* Thin Progress Bar with Glowing Thumb */}
                <div className="flex items-center gap-2.5 mb-2.5">
                  <span
                    className={`text-[11px] font-mono w-9 text-right tabular-nums ${
                      darkMode ? 'text-white/65' : 'text-slate-600'
                    }`}
                  >
                    {formatTime(currentTime)}
                  </span>

                  <div className="relative flex-1 h-5 flex items-center group">
                    <div
                      className={`w-full h-1 rounded-full overflow-hidden ${
                        darkMode ? 'bg-white/15' : 'bg-slate-900/15'
                      }`}
                    >
                      <div
                        style={{
                          width: `${
                            duration > 0
                              ? Math.min(100, (currentTime / duration) * 100)
                              : 0
                          }%`,
                        }}
                        className={`h-full rounded-full ${
                          darkMode ? 'bg-white' : 'bg-slate-900'
                        }`}
                      />
                    </div>
                    {/* Glowing Thumb */}
                    <div
                      style={{
                        left: `${
                          duration > 0
                            ? Math.min(100, (currentTime / duration) * 100)
                            : 0
                        }%`,
                      }}
                      className={`pointer-events-none absolute -translate-x-1/2 w-3 h-3 rounded-full transition-transform group-hover:scale-125 ${
                        darkMode
                          ? 'bg-white shadow-[0_0_12px_rgba(255,255,255,0.9)]'
                          : 'bg-slate-900 shadow-[0_0_10px_rgba(15,23,42,0.4)]'
                      }`}
                    />
                    <input
                      type="range"
                      min={0}
                      max={duration || 30}
                      step={0.05}
                      value={Math.min(currentTime, duration || 30)}
                      disabled={!audioSrc && !ytVideoId}
                      aria-label="Пешрафти суруд"
                      onChange={(e) => {
                        const val = parseFloat(e.target.value);
                        setCurrentTime(val);
                        if (ytVideoId && ytPlayerRef.current && ytReady) {
                          ytPlayerRef.current.seekTo(val, true);
                          syncClock();
                        } else if (audioRef.current) {
                          audioRef.current.currentTime = val;
                          syncClock();
                        }
                      }}
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    />
                  </div>

                  <span
                    className={`text-[11px] font-mono w-9 tabular-nums ${
                      darkMode ? 'text-white/65' : 'text-slate-600'
                    }`}
                  >
                    {formatTime(duration)}
                  </span>
                </div>

                {/* Controls Row: Spinning Cover, Title/Artist, Upload, Volume, Round Play/Pause */}
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={`relative w-11 h-11 sm:w-12 sm:h-12 rounded-full overflow-hidden shrink-0 shadow-lg ring-2 ring-white/20 ${
                        isPlaying ? 'animate-spin-slow' : ''
                      }`}
                    >
                      {selectedSong.artwork ? (
                        <img
                          src={selectedSong.artwork}
                          alt={selectedSong.title}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full bg-slate-800 flex items-center justify-center text-white/60">
                          <Disc3 className="w-6 h-6" />
                        </div>
                      )}
                      <div className="absolute inset-0 m-auto w-2.5 h-2.5 rounded-full bg-black/60 border border-white/30" />
                    </div>

                    <div className="min-w-0">
                      <p className="font-bold text-sm sm:text-base truncate leading-tight">
                        {selectedSong.title}
                      </p>
                      <p
                        className={`text-xs truncate mt-0.5 flex items-center gap-1.5 ${
                          darkMode ? 'text-white/60' : 'text-slate-600'
                        }`}
                      >
                        {audioStatus === 'downloading' ? (
                          <>
                            <Loader2 className="w-3 h-3 animate-spin text-emerald-400 shrink-0" />
                            <span className="text-emerald-400 font-medium">
                              {audioStatusText || 'Мусиқӣ боргирӣ шуда истодааст...'}
                            </span>
                          </>
                        ) : (
                          <span>
                            {customAudioName || selectedSong.artist}
                            {audioStatusText ? ` • ${audioStatusText}` : ''}
                          </span>
                        )}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {/* Upload Custom Full Audio File */}
                    <label
                      className={`liquid-press cursor-pointer min-h-[44px] px-3.5 rounded-full text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                        darkMode
                          ? 'bg-white/10 hover:bg-white/15 text-white'
                          : 'bg-slate-900/10 hover:bg-slate-900/15 text-slate-900'
                      }`}
                      title="Файли пурраи аудиоро бор кунед"
                    >
                      <Upload className="w-4 h-4" />
                      <span className="hidden sm:inline">Боркунии аудио</span>
                      <input
                        type="file"
                        accept="audio/*"
                        onChange={handleAudioUpload}
                        className="hidden"
                      />
                    </label>

                    {/* Volume / Mute Button */}
                    <button
                      onClick={() => setIsMuted((m) => !m)}
                      disabled={!audioSrc && !ytVideoId}
                      className={`liquid-press w-11 h-11 rounded-full flex items-center justify-center disabled:opacity-35 ${
                        darkMode
                          ? 'bg-white/10 hover:bg-white/15 text-white'
                          : 'bg-slate-900/10 hover:bg-slate-900/15 text-slate-900'
                      }`}
                      aria-label="Овоз"
                    >
                      {isMuted ? (
                        <VolumeX className="w-4 h-4 text-rose-400" />
                      ) : (
                        <Volume2 className="w-4 h-4" />
                      )}
                    </button>

                    {/* Large Round Primary Play / Pause Button */}
                    <button
                      onClick={togglePlayPause}
                      disabled={!audioSrc && !ytVideoId}
                      className={`liquid-press w-12 h-12 rounded-full flex items-center justify-center disabled:opacity-35 shadow-xl ${
                        (audioSrc || ytVideoId) && !isPlaying && audioStatus === 'ready'
                          ? 'ring-2 ring-emerald-400/80 animate-pulse'
                          : ''
                      } ${
                        darkMode
                          ? 'bg-gradient-to-b from-white to-white/85 text-slate-950 shadow-white/20'
                          : 'bg-gradient-to-b from-slate-900 to-slate-800 text-white shadow-slate-900/25'
                      }`}
                      aria-label={isPlaying ? 'Таваққуф' : 'Пахш'}
                    >
                      {isPlaying ? (
                        <Pause className="w-5 h-5 fill-current" />
                      ) : (
                        <Play className="w-5 h-5 fill-current ml-0.5" />
                      )}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* OpenRouter / Gemini API Key Modal */}
      {showApiKeyModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md"
          onClick={() => setShowApiKeyModal(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={getLiquidGlassStyle(true)}
            className="w-full max-w-md rounded-3xl border p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-full bg-emerald-500/20 text-emerald-400 flex items-center justify-center">
                <Key className="w-5 h-5" />
              </div>
              <div>
                <h2 className="font-bold text-base">Калиди API (Groq / OpenRouter / Gemini)</h2>
                <p className={`text-xs ${darkMode ? 'text-white/60' : 'text-slate-600'}`}>
                  Барои Groq (openai/gpt-oss-120b), OpenRouter ё Gemini. Метавонед чанд калидро бо сатри нав ё вергул гузоред.
                </p>
              </div>
            </div>

            <textarea
              rows={3}
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder="gsk_... ё sk-or-v1-... ё AIzaSy..."
              className={`w-full px-4 py-3 rounded-2xl border text-xs font-mono focus:outline-none resize-none ${
                darkMode
                  ? 'bg-white/10 border-white/15 text-white placeholder-white/40'
                  : 'bg-white/70 border-slate-300 text-slate-900 placeholder-slate-400'
              }`}
            />

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setShowApiKeyModal(false)}
                className={`px-4 py-2.5 rounded-full text-xs font-semibold ${
                  darkMode ? 'bg-white/10 hover:bg-white/15' : 'bg-slate-200 hover:bg-slate-300'
                }`}
              >
                Бекор кардан
              </button>
              <button
                type="button"
                onClick={() => {
                  const trimmed = apiKeyInput.trim();
                  if (trimmed) {
                    localStorage.setItem(GEMINI_KEY_STORAGE, trimmed);
                  } else {
                    localStorage.removeItem(GEMINI_KEY_STORAGE);
                  }
                  setHasApiKey(Boolean(getGeminiApiKey()));
                  setShowApiKeyModal(false);
                }}
                className="px-5 py-2.5 rounded-full text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-slate-950 flex items-center gap-1.5"
              >
                <Check className="w-4 h-4" />
                Сабт кардан
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}