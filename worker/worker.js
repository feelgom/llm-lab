// 실습 페이지(index.html)가 보낸 기록을 모아 두었다가 함께 보는 화면(board.html)에 돌려준다.
// 받는 것은 글자뿐이다. API 키와 사진은 실습 페이지가 보내지 않는다.
const ORIGIN = "https://llm-lab.feelgom.dev";
const CAPS = { nick: 12, task: 20, cond: 300, model: 60, truth: 40, answer: 600, verdict: 80 };   // 칸마다 받는 글자 수 상한
const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Access-Control-Allow-Origin": "*", "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // 기록 한 건 받기. 실습 페이지에서 온 요청만 받는다.
    if (request.method === "POST" && url.pathname === "/log") {
      if (request.headers.get("Origin") !== ORIGIN) return json({ error: "origin" }, 403);
      const text = await request.text();
      if (text.length > 4000) return json({ error: "too long" }, 413);
      let body;
      try { body = JSON.parse(text); } catch { return json({ error: "json" }, 400); }
      const s = (key) => String(body?.[key] ?? "").slice(0, CAPS[key]);
      if (!s("task") || !s("model")) return json({ error: "empty" }, 400);
      const now = Date.now();
      // ponytail: 전체를 통틀어 1분에 300건까지만 받는다. 참가자가 수백 명이 되면 사람별 제한으로 바꾼다.
      const { n } = await env.DB.prepare("SELECT COUNT(*) AS n FROM events WHERE at > ?").bind(now - 60000).first();
      if (n >= 300) return json({ error: "busy" }, 429);
      await env.DB.prepare("INSERT INTO events (at, nick, task, cond, model, truth, answer, verdict, sec, cost, calls) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(now, s("nick"), s("task"), s("cond"), s("model"), s("truth"), s("answer"), s("verdict"),
          Number(body.sec) || 0, Number(body.cost) || 0, Math.min(Number(body.calls) || 1, 100)).run();
      return json({ ok: true });
    }

    // after보다 뒤에 들어온 기록을 오래된 것부터 돌려준다. 처음 열 때(after=0)는 최근 300건.
    if (request.method === "GET" && url.pathname === "/feed") {
      const after = Number(url.searchParams.get("after")) || 0;
      const { results } = await env.DB.prepare("SELECT * FROM events WHERE id > ? ORDER BY id DESC LIMIT 300").bind(after).all();
      return json({ events: results.reverse() });
    }

    // 저장소 주소를 그냥 열면 함께 보는 화면으로 보낸다.
    if (request.method === "GET" && url.pathname === "/") return Response.redirect(ORIGIN + "/board.html", 302);

    return json({ error: "not found" }, 404);
  },
};
