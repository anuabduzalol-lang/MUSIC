# 🎵 Lyrics Studio — Омӯзиши забон бо суруд

Веб-муроҷиати муосир барои омӯзиши забон тавассути сурудҳо: матни суруд бо вакт-белгӣ (synced lyrics), тарҷумаи тоҷикӣ ва талаффузи кириллӣ барои ҳар сатр.

---

## 👤 Созанда

| | |
|---|---|
| **Созанда** | **ҲАМАДОНИ** |
| **Телеграм** | [@hamadon_ll8](https://t.me/hamadon_ll8) |
| **Вотсап** | **999998842** |

> Барои ҳамкори ё саволи техники нависед: Телеграм **@hamadon_ll8** ё Вотсап **999998842**

---

## ✨ Имкониятҳо

- 🔍 Ҷустуҷӯи сурудҳо ва иҷрокунандагон
- ⬆️ **Боркунии мусиқӣ аз файли худ** — мусиқӣ ҳеҷ гоҳ худкор зеркашӣ намешавад; корбар файли аудиоии худро (MP3/M4A/WAV) аз телефон ё компютербор мекунад
- 🔒 **Пахш танҳо пас аз боркунӣ** — то файли мусиқӣ бор нашавад, тугмаи «Пахш» ғайрифаъол аст
- 🎧 Пахши суруд бо матни ҳамоҳангшуда (LRC)
- 🌍 Тарҷумаи автоматии сатрҳо ба забони тоҷикӣ (Groq / OpenRouter / Gemini)
- 🔤 Талаффузи кириллии сатрҳои хоригӣ (масалан, "I love you" → "Ай лав ю")
- 💾 Кэши натиҷаҳо (localStorage + сервер)
- 🌙 Режими шабона / рӯзона
- 🚫 Бе нишонаи Netlify — нишонаи «app.netlify.com» аз сайт пурра хориҷ карда шудааст

## 🛠 Технологияҳо

- **Frontend:** React 18 + TypeScript + Vite + Tailwind CSS + lucide-react
- **Backend:** Netlify Serverless Functions (`netlify/functions/`, v2)
  - `netlify/functions/translate.ts` — тарҷума тавассути Groq API
  - `netlify/functions/lyrics-cache.ts` — кэши матни тарҷумашуда дар сервер
  - `netlify/functions/yt-search.ts` — (эндебоз) ҷустуҷӯи видео аз YouTube
- **Манбаи матн:** [lrclib.net](https://lrclib.net)

## 🚀 Гузоштан ба хостинги ройгон (Netlify)

1. Дар [app.netlify.com](https://app.netlify.com) бо ҳисоби GitHub ворид шавед
2. **Add new site → Import an existing project** → ин репозиторияро интихоб кунед
3. Дар бахши **Site configuration → Environment variables** илова кунед:
   - `GROQ_API_KEY` = калиди худ (ройгон аз [console.groq.com](https://console.groq.com))
4. Тугмаи **Deploy**-ро пахш кунед — ҳамин!

**Муҳим:** агар `GROQ_API_KEY` танзим нашуда бошад, ҳар истифодабаранда метавонад калиди худро дар танзимоти app ворид кунед.

## 💻 Иҷрои маҳаллӣ

```bash
npm install
cp .env.example .env.local   # калиди GROQ_API_KEY-ро ворид кунед
npm run dev
```

## 📁 Сохтори лоиҳа

```
├── netlify/functions/    # Serverless functions (Netlify v2)
│   ├── translate.ts      # Тарҷума (Groq API)
│   ├── yt-search.ts      # Ҷустуҷӯи YouTube
│   └── lyrics-cache.ts   # Кэши серверӣ
├── api/                  # Версияи Vercel (эндебоз)
├── src/
│   ├── main.tsx          # Нуқтаи дастравии React
│   └── App.tsx           # Барномаи асосӣ
├── index.html            # Танзимоти бартарафкунии нишонаи Netlify
├── netlify.toml
├── package.json
├── tailwind.config.js
├── postcss.config.js
├── vite.config.ts
└── tsconfig.json
```

---

**© ҲАМАДОНИ** — Телеграм: [@hamadon_ll8](https://t.me/hamadon_ll8) | Вотсап: 999998842
