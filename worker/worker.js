// 실습 페이지(index.html)가 보낸 기록을 모아 두었다가 함께 보는 화면(board.html)에 돌려준다.
// 받는 것은 질문, 모델의 답, 모델에 보낸 그림(줄인 것)이다. API 키는 실습 페이지가 보내지 않는다.
// 익명 설문(survey.html)의 답과, 자료를 받을 메일 주소도 여기서 받는다. 둘은 서로 다른 표에 따로 적는다.
// 설문 결과(results.html)는 비밀번호(RESULTS_KEY, wrangler secret)를 보낸 사람에게만 돌려준다.
const ORIGIN = "https://llm-lab.feelgom.dev";
const CAPS = { nick: 12, task: 20, cond: 300, model: 60, truth: 40, answer: 600, verdict: 80 };   // 칸마다 받는 글자 수 상한
const IMG = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/;      // 그림은 PNG, JPEG만 받는다
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});

// 실습 페이지에서 온 POST만 받아 JSON으로 읽는다. 돌려주는 값: [본문, 거절 응답]
async function readPost(request, max) {
  if (request.headers.get("Origin") !== ORIGIN) return [null, json({ error: "origin" }, 403)];
  const text = await request.text();
  if (text.length > max) return [null, json({ error: "too long" }, 413)];
  try { return [JSON.parse(text), null]; } catch { return [null, json({ error: "json" }, 400)]; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 기록 한 건 받기
    if (request.method === "POST" && url.pathname === "/log") {
      const [body, refused] = await readPost(request, 400000);
      if (refused) return refused;
      const s = (key) => String(body?.[key] ?? "").slice(0, CAPS[key]);
      if (!s("task") || !s("model")) return json({ error: "empty" }, 400);
      const img = typeof body.img === "string" && IMG.test(body.img) ? body.img : null;     // 그림이 이상하면 글자만 남긴다
      const now = Date.now();
      // ponytail: 전체를 통틀어 1분에 300건까지만 받는다. 참가자가 수백 명이 되면 사람별 제한으로 바꾼다.
      const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE at > ?").bind(now - 60000).first();
      if (n >= 300) return json({ error: "busy" }, 429);
      await env.DB.prepare("INSERT INTO events (at, nick, task, cond, model, truth, answer, verdict, sec, cost, calls, img) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(now, s("nick"), s("task"), s("cond"), s("model"), s("truth"), s("answer"), s("verdict"),
          Number(body.sec) || 0, Number(body.cost) || 0, Math.min(Number(body.calls) || 1, 100), img).run();
      return json({ ok: true });
    }

    // after보다 뒤에 들어온 기록을 오래된 것부터 돌려준다. 처음 열 때(after=0)는 최근 300건.
    // 그림은 무거우므로 여기서는 있는지(pic)만 알려 주고, 그림 자체는 /img/번호 로 따로 준다.
    if (request.method === "GET" && url.pathname === "/feed") {
      const after = Number(url.searchParams.get("after")) || 0;
      const { results } = await env.DB.prepare(
        "SELECT id, at, nick, task, cond, model, truth, answer, verdict, sec, cost, calls, img IS NOT NULL AS pic FROM events WHERE id > ? ORDER BY id DESC LIMIT 300",
      ).bind(after).all();
      return json({ events: results.reverse() });
    }

    // 기록에 딸린 그림 한 장
    const picId = url.pathname.match(/^\/img\/(\d+)$/);
    if (request.method === "GET" && picId) {
      const row = await env.DB.prepare("SELECT img FROM events WHERE id = ?").bind(Number(picId[1])).first();
      const parts = row?.img?.match(IMG);
      if (!parts) return json({ error: "not found" }, 404);
      return new Response(Uint8Array.from(atob(parts[2]), (c) => c.charCodeAt(0)), {
        headers: { "Content-Type": parts[1], "Cache-Control": "public, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff" },
      });
    }

    // 익명 설문 한 건 받기. 숫자, 글자, 글자 목록만 남겨서 통째로 적어 둔다. 누가 보냈는지는 적지 않는다.
    if (request.method === "POST" && url.pathname === "/survey") {
      const [body, refused] = await readPost(request, 6000);
      if (refused) return refused;
      const clean = {};
      for (const [key, v] of Object.entries(body || {})) {
        if (!/^[a-z0-9]{1,12}$/.test(key)) continue;
        if (typeof v === "number") clean[key] = v;
        else if (typeof v === "string") clean[key] = v.slice(0, 1000);
        else if (Array.isArray(v)) clean[key] = v.slice(0, 12).map((x) => String(x).slice(0, 40));
      }
      if (!Object.keys(clean).length) return json({ error: "empty" }, 400);
      const now = Date.now();
      const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM survey WHERE at > ?").bind(now - 60000).first();
      if (n >= 120) return json({ error: "busy" }, 429);
      await env.DB.prepare("INSERT INTO survey (at, data) VALUES (?, ?)").bind(now, JSON.stringify(clean)).run();
      return json({ ok: true });
    }

    // 자료를 받을 메일 주소 한 건 받기. 설문 답과 이어 볼 수 없게 주소만 적는다(시각도, 들어온 순서도 남기지 않는다).
    if (request.method === "POST" && url.pathname === "/mail") {
      const [body, refused] = await readPost(request, 400);
      if (refused) return refused;
      const email = String(body?.email ?? "").trim().toLowerCase();
      if (email.length > 254 || !/^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/.test(email)) return json({ error: "email" }, 400);
      // ponytail: 시각을 남기지 않으므로 분당 제한 대신 전체 500건까지만 받는다. 큰 행사에 쓰려면 다른 제한으로 바꾼다.
      const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM mail").first();
      if (n >= 500) return json({ error: "busy" }, 429);
      await env.DB.prepare("INSERT OR IGNORE INTO mail (email) VALUES (?)").bind(email).run();
      return json({ ok: true });
    }

    // 설문 결과 돌려주기. 비밀번호가 맞을 때만 답과 메일 주소를 준다. 둘은 여기서도 따로 주고, 주소는 글자 순으로만 준다.
    if (request.method === "POST" && url.pathname === "/results") {
      const [body, refused] = await readPost(request, 200);
      if (refused) return refused;
      // ponytail: 비밀번호가 길고 무작위라서 틀린 횟수는 세지 않는다. 사람이 지은 짧은 비밀번호로 바꾸려면 횟수 제한을 넣는다.
      const enc = new TextEncoder(), got = enc.encode(String(body?.key ?? "")), want = enc.encode(env.RESULTS_KEY || "");
      if (!want.length || got.length !== want.length || !crypto.subtle.timingSafeEqual(got, want)) return json({ error: "key" }, 401);
      const [answers, mails] = await env.DB.batch([
        env.DB.prepare("SELECT data FROM survey ORDER BY id"),
        env.DB.prepare("SELECT email FROM mail ORDER BY email"),
      ]);
      return json({ answers: answers.results.map((r) => JSON.parse(r.data)), mails: mails.results.map((r) => r.email) });
    }

    // 저장소 주소를 그냥 열면 함께 보는 화면으로 보낸다.
    if (request.method === "GET" && url.pathname === "/") return Response.redirect(ORIGIN + "/board.html", 302);

    return json({ error: "not found" }, 404);
  },
};
