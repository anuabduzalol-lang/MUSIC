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
- 🎧 Пахши суруд бо матни ҳамоҳангшуда (LRC)
- 🌍 Тарҷумаи автоматии сатрҳо ба забони тоҷикӣ (Groq / OpenRouter / Gemini)
- 🔤 Талаффузи кириллии сатрҳои хоригӣ (масалан, "I love you" → "Ай лав ю")
- 💾 Кэши натиҷаҳо (localStorage + сервер)
- 🌙 Режими шабона / рӯзона
- ⬆️ Боркадани файли LRC-и шахсӣ

## 🛠 Технологияҳо

- **Frontend:** React 18 + TypeScript + Vite + Tailwind CSS + lucide-react
- **Backend:** Serverless Functions (Netlify ва Vercel ҳам дастгирӣ мешаванд)
  - `translate` — тарҷума тавассути Groq API
  - `yt-search` — ҷустуҷӯи видео аз YouTube
  - `lyrics-cache` — кэши матни тарҷумашуда дар сервер
- **Манбаи матн:** [lrclib.net](https://lrclib.net)

## 🚀 Гузоштан ба хостинги ройгон

### Netlify (тавсия мешавад)

1. Дар [app.netlify.com](https://app.netlify.com) тугмаи **Sign up with GitHub**-ро пахш кунед
2. **Add new site → Import an existing project → Deploy with GitHub** → репозиторияи `MUSIC`-ро интихоб кунед
3. Аввал **Deploy**-ро пахш кунед
4. Баъд: **Site configuration → Environment variables → Add a variable**:
   - Key: `GROQ_API_KEY`
   - Value: калиди худ (ройгон аз [console.groq.com](https://console.groq.com))
5. **Deploys → Trigger deploy → Clear cache and deploy site**

### Vercel (алтернативӣ)

1. Дар [vercel.com](https://vercel.com) бо ҳисоби GitHub ворид шавед
2. **Add New → Project** → ин репозиторияро интихоб кунед
3. Дар бахши **Environment Variables** илова кунед:
   - `GROQ_API_KEY` = калиди худ
4. Тугмаи **Deploy**-ро пахш кунед — ҳамин!

**Муҳим:** агар `GROQ_API_KEY` танзим нашуда бошад, ҳар истифодабаранда метавонад калиди худро дар танзимоти app ворид кунад.

## 💻 Иҷрои маҳаллӣ

```bash
npm install
cp .env.example .env.local   # калиди GROQ_API_KEY-ро ворид кунед
npm run dev
```

## 📁 Сохтори лоиҳа

```
├── api/                  # Serverless functions (формат Vercel)
├── netlify/
│   └── functions/        # Serverless functions (формат Netlify)
│       ├── translate.ts
│       ├── yt-search.ts
│       └── lyrics-cache.ts
├── netlify.toml          # Конфиги Netlify (build + redirects)
├── src/
│   ├── main.tsx          # Нуқтаи дастравии React
│   └── App.tsx           # Wrapper (re-export аз файли асосӣ)
├── lyrics_studio_tajik_lyric_learning_app.tsx   # Коди асосии барнома
├── index.html
├── package.json
├── vite.config.ts
└── tsconfig.json
```

---

**© ҲАМАДОНИ** — Телеграм: [@hamadon_ll8](https://t.me/hamadon_ll8) | Вотсап: 999998842
