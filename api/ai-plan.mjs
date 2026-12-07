// Серверная функция Vercel (/api/ai-plan): прокси к Groq. Ключ хранится ТОЛЬКО в переменной окружения GROQ_API_KEY.
const MODEL = process.env.GROQ_MODEL || "llama-3.3-70b-versatile";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

const num = (v, min, max) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};
const txt = (v, max = 200) => String(v ?? "").replace(/[\u0000-\u001f]/g, " ").slice(0, max);

async function handler(req) {
  if (req.method !== "POST") return json({ error: "Метод не поддерживается" }, 405);

  // Защита от чужих сайтов и огромных запросов (иначе кто угодно сможет тратить твой лимит Groq)
  const origin = req.headers.get("origin");
  if (origin) {
    try { if (new URL(origin).host !== new URL(req.url).host) return json({ error: "Запрещено" }, 403); }
    catch { return json({ error: "Запрещено" }, 403); }
  }
  if (Number(req.headers.get("content-length") || 0) > 20000) return json({ error: "Слишком большой запрос" }, 413);

  const key = process.env.GROQ_API_KEY;
  if (!key) return json({ error: "На сервере не задан GROQ_API_KEY" }, 500);

  let body;
  try { body = await req.json(); } catch { return json({ error: "Некорректный запрос" }, 400); }

  const p = body?.profile || {};
  const age = num(p.a, 16, 90), h = num(p.h, 120, 230), w = num(p.w, 35, 250);
  const days = num(p.d, 2, 6), lv = num(p.lv, 0, 2);
  if (!age || !h || !w || !days || lv === null) return json({ error: "Проверь данные профиля" }, 400);

  const goals = { gain: "набор мышечной массы", loss: "снижение веса", keep: "поддержание формы", str: "сила и выносливость" };
  const places = { gym: "тренажёрный зал", home: "дома", out: "улица / турники" };
  const levels = ["начинающий", "средний", "опытный"];

  const foods = Array.isArray(p.food) ? p.food.slice(0, 150).map((x) => txt(x, 40)).filter(Boolean) : [];
  const c = body?.calc || {};
  const profileText = [
    `Возраст: ${age}, рост: ${h} см, вес: ${w} кг, пол: ${p.sex === "m" ? "мужской" : p.sex === "f" ? "женский" : "не указан"}`,
    `Цель: ${goals[p.g] || "поддержание формы"}; уровень: ${levels[lv]}; тренировок в неделю: ${days}; место: ${places[p.loc] || "зал"}`,
    `Норма (рассчитана сайтом, НЕ меняй): ${num(c.k, 800, 6000)} ккал, Б ${num(c.P, 20, 500)} г, Ж ${num(c.F, 10, 300)} г, У ${num(c.C, 0, 900)} г`,
    `Продукты, которые выбрал пользователь: ${foods.length ? foods.join(", ") : "не выбраны"}`,
    `Аллергии/непереносимость: ${txt(p.alr) || "нет"}`,
    `Травмы/ограничения: ${txt(p.ijr) || "нет"}`,
    `Текущий план сайта: ${txt(JSON.stringify(body?.plan || []), 2500)}`,
  ].join("\n");

  const system =
    "Ты фитнес-тренер и нутрициолог в приложении БазаРоста. Отвечай по-русски, коротко и по делу. " +
    "Не ставь диагнозов, не назначай лекарства и добавки. Калории и БЖУ не пересчитывай — они уже заданы. " +
    "В разделе питания называй ТОЛЬКО продукты из списка, который выбрал пользователь, других продуктов не предлагай. Если список не выбран, давай общие советы без конкретных названий продуктов. " +
    "Учитывай аллергии и травмы: не предлагай запрещённые продукты и опасные упражнения. " +
    "Ответ строго в JSON вида: {\"summary\":\"...\",\"workout\":[\"...\"],\"nutrition\":[\"...\"],\"recovery\":[\"...\"]}. " +
    "Каждый массив — 3–5 коротких пунктов.";

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 25000);
  try {
    const r = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      signal: ctrl.signal,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.5,
        max_tokens: 900,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: profileText },
        ],
      }),
    });
    if (!r.ok) {
      const code = r.status === 429 ? 429 : 502;
      return json({ error: r.status === 429 ? "Лимит Groq исчерпан, попробуй позже" : "Ошибка ИИ-сервиса" }, code);
    }
    const data = await r.json();
    let out;
    try { out = JSON.parse(data.choices[0].message.content); }
    catch { return json({ error: "ИИ вернул некорректный ответ, повтори запрос" }, 502); }
    const arr = (a) => (Array.isArray(a) ? a.slice(0, 6).map((x) => txt(x, 300)) : []);
    return json({
      summary: txt(out.summary, 500),
      workout: arr(out.workout),
      nutrition: arr(out.nutrition),
      recovery: arr(out.recovery),
    });
  } catch (e) {
    return json({ error: e.name === "AbortError" ? "ИИ отвечает слишком долго" : "Сбой запроса" }, 504);
  } finally {
    clearTimeout(t);
  }
}

export const POST = handler;
export const GET = () => json({ error: "Метод не поддерживается" }, 405);
