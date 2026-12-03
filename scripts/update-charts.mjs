// 매일 차트를 받아 data/rankings.js 의 음악 메뉴(전세계·대한민국 실시간)를 갱신하고,
// META(갱신일·데이터 기간)를 다시 계산합니다. 결과는 data/update-status.json 에 남깁니다.
// 실행: node scripts/update-charts.mjs   (GitHub Actions가 매일 0시 20분·7시 20분(한국 시간)에 실행)
// 받는 곳: kworb.net/youtube (최근 24시간 조회수 차트). Playboard는 접속 가능 여부만 기록합니다.
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const RFILE = path.join(root, "data/rankings.js");
const UA = { "user-agent": "Mozilla/5.0 (compatible; today1-bot; +https://sally1963.github.io/today1/)" };
const status = { ran: new Date().toISOString(), music: null, playboard: {}, meta: null, errors: [] };

// 한국 시간 날짜
const kst = d => new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10);
const today = kst(new Date());

const src = await readFile(RFILE, "utf8");
const lines = src.split("\n");
const mi = lines.findIndex(l => l.startsWith("window.META="));
const ri = lines.findIndex(l => l.startsWith("window.RANKINGS="));
const META = JSON.parse(lines[mi].slice("window.META=".length).replace(/;\s*$/, ""));
const R = JSON.parse(lines[ri].slice("window.RANKINGS=".length).replace(/;\s*$/, ""));

const asofDate = s => { const m = String(s || "").match(/(20\d\d)\.(\d\d)\.(\d\d)/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const dot = d => d.replaceAll("-", ".");
const decode = s => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).trim();

// ---------- 1. kworb 24시간 차트 ----------
async function kworb() {
  const r = await fetch("https://kworb.net/youtube/", { headers: UA });
  if (!r.ok) throw new Error(`kworb HTTP ${r.status}`);
  const html = await r.text();
  // 기준 시각: "Last updated: 2026-12-02 18:15 EDT" 같은 문구 (미국 동부 시간 → 차트 날짜로 사용)
  const lu = html.match(/updated[^0-9]{0,60}(20\d\d)[-/.](\d\d)[-/.](\d\d)/i) || html.match(/(20\d\d)[-/.](\d\d)[-/.](\d\d)/);
  const chartDate = lu ? `${lu[1]}-${lu[2]}-${lu[3]}` : null;
  const rows = [];
  for (const tr of html.split(/<tr[\s>]/i).slice(1)) {
    const a = tr.match(/href="[^"]*?(?:video\/|watch\?v=)([A-Za-z0-9_-]{11})(?:\.html)?"[^>]*>([\s\S]*?)<\/a>/i);
    if (!a) continue;
    const text = decode(a[2].replace(/<[^>]+>/g, ""));
    const cells = [...tr.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m => m[1].replace(/<[^>]+>/g, "").trim());
    const rank = /^\d+$/.test(cells[0] || "") ? Number(cells[0]) : rows.length + 1;
    const nums = cells.slice(1).map(c => c.replace(/,/g, "")).filter(c => /^\d{4,}$/.test(c)).map(Number);
    if (!nums.length) continue;
    rows.push({ rank, id: a[1], text, views: nums[0] });
  }
  if (rows.length < 50) throw new Error(`kworb 표를 읽지 못함 (행 ${rows.length}개)`);
  return { chartDate, rows };
}

// kworb 제목은 유튜브 원제목 그대로입니다. "제목 | 가수 | …" 꼴이면 첫 칸을 제목, 둘째 칸을 가수로 씁니다.
const split = text => {
  const p = text.split("|").map(x => x.trim()).filter(Boolean);
  if (p.length < 2) return ["", text.trim()];
  const ar = p[1].replace(/^@/, "");
  return [ar.length <= 40 && !/official|video|lyric|audio|full/i.test(ar) ? ar : "", p[0]];
};

// K팝 판별: 한국 가수 이름 목록 또는 제목에 한글. 사용자 결정에 따른 제외 규칙 포함.
const KPOP = ["&TEAM","ROSÉ","ROSE","PSY","ILLIT","LISA","NAYEON","TWICE","KISS OF LIFE","LE SSERAFIM","BIGBANG","BTS","Stray Kids","JENNIE","JISOO","BLACKPINK","CL","aespa","IVE","NewJeans","NJZ","SEVENTEEN","ENHYPEN","TOMORROW X TOGETHER","TXT","ATEEZ","BABYMONSTER","Hearts2Hearts","CORTIS","ALLDAY PROJECT","ZEROBASEONE","RIIZE","NMIXX","ITZY","j-hope","Jimin","Jung Kook","Jungkook","RM","SUGA","Agust D","G-DRAGON","TAEYANG","EXO","Red Velvet","NCT","WayV","SUNMI","IU","LE SSERAFIM","fromis_9","STAYC","(G)I-DLE","i-dle","TREASURE","MONSTA X","THE BOYZ","P1Harmony","xikers","KickFlip","izna","MEOVV","UNIS","QWER","BOYNEXTDOOR","TWS","PLAVE","DAY6","ZICO","Hwasa","MAMAMOO","Jackson Wang","HYOLYN","BIBI","Jessi","TAEYEON","Girls' Generation","SHINee","KEY","Kep1er","WOOAH","tripleS","ARTMS","YOUNG POSSE","SANTOS BRAVOS"];
const EXCL = [/KATSEYE/i, /KPop Demon Hunters/i, /HUNTR\/X/i, /Saja Boys/i, /K\/DA/i, /NiziU/i, /Sony Animation/i, /lyric video/i, /dance (performance|practice)/i, /performance (ver|video)/i, /choreography/i, /conceptual performance/i, /SKZ-PLAYER/i];
const esc = n => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const has = (n, t) => new RegExp(`(^|[^A-Za-z])${esc(n)}([^A-Za-z]|$)`).test(t);
const isKpop = (t) => {
  const named = KPOP.some(n => has(n, t));
  if (!named && !/[가-힣]/.test(t)) return false;
  if (EXCL.filter(r => !/KATSEYE/.test(r.source)).some(r => r.test(t))) return false;
  // KATSEYE는 한국 가수와 함께한 곡(예: LE SSERAFIM x ILLIT x KATSEYE)만 포함
  if (/KATSEYE/i.test(t)) return named;
  return true;
};

try {
  const { chartDate, rows } = await kworb();
  const prevG = asofDate(R["music-global"].daily.asof), prevK = asofDate(R["music-kr"].daily.asof);
  status.music = { chartDate, rows: rows.length, prev: prevG, top: rows.slice(0, 3).map(r => `${r.rank}. ${r.text} ${r.views} ${r.id}`) };
  if (!chartDate) throw new Error("kworb 기준일을 찾지 못함");
  if (prevG && chartDate <= prevG) { status.music.result = "기존보다 새 데이터 아님(그대로 둠)"; }
  else {
    const g = rows.slice(0, 10).map(r => { const [ar, ti] = split(r.text); return [ti, `${ar ? ar + " · " : ""}차트 ${r.rank}위`, r.views, r.id]; });
    const G = R["music-global"].daily;
    const oldTop = G.items[0]?.[3];
    G.asof = `${dot(chartDate)} · kworb ‘최근 24시간 조회수’ 차트(전세계) TOP 10`;
    G.items = g;
    if (oldTop !== g[0][3]) delete G.note; // 1위가 바뀌면 이전 설명은 맞지 않으므로 지움(해설은 Claude 작업이 씀)
    const k = rows.filter(r => isKpop(r.text)).slice(0, 15).map(r => { const [ar, ti] = split(r.text); return [ti, `${ar ? ar + " · " : ""}차트 ${r.rank}위`, r.views, r.id]; });
    if (k.length >= 8 && (!prevK || chartDate > prevK)) {
      const K = R["music-kr"].daily;
      K.asof = `${dot(chartDate)} · kworb ‘최근 24시간 조회수’ 차트(전세계 합산) 중 K팝 뮤직비디오`;
      K.items = k;
      K.note = "HYBE·게펜의 미국 그룹 KATSEYE 단독 곡, 애니메이션 ‘KPop Demon Hunters’ 곡, 일본 그룹 NiziU 곡과 안무·공연 영상은 South Korea 가수 뮤직비디오가 아니라서 뺐습니다.";
    }
    status.music.result = `갱신: 전세계 1위 ${g[0][0]} / K팝 ${k.length}곡`;
  }
} catch (e) { status.errors.push("music: " + e.message); }

// ---------- 2. Playboard 접속 확인 (다른 메뉴용, 기록만) ----------
for (const [name, u] of [
  ["kr-videos", "https://playboard.co/en/chart/video/most-viewed-all-videos-in-south-korea-daily"],
  ["kr-channels", "https://playboard.co/en/youtube-ranking/most-viewed-all-channels-in-south-korea-daily"],
]) {
  try { const r = await fetch(u, { headers: UA }); const t = await r.text(); status.playboard[name] = `${r.status} ${t.length}B`; }
  catch (e) { status.playboard[name] = "error " + e.message; }
}

// ---------- 3. META 다시 계산 ----------
const ds = Object.values(R).map(v => asofDate(v.daily?.asof)).filter(Boolean).sort();
META.updated = today;
if (ds.length) { META.dataFrom = ds[0]; META.dataTo = ds[ds.length - 1]; }
status.meta = META;

lines[mi] = "window.META=" + JSON.stringify(META).replace(/":/g, '": ').replace(/,"/g, ', "') + ";";
lines[ri] = "window.RANKINGS=" + JSON.stringify(R) + ";";
await writeFile(RFILE, lines.join("\n"));
await writeFile(path.join(root, "data/update-status.json"), JSON.stringify(status, null, 1) + "\n");
console.log(JSON.stringify(status, null, 1));
if (status.errors.length) { console.log("::error::" + status.errors.join(" / ")); process.exitCode = 1; }
