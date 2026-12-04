// 유튜브 공식 API로 인플루언서·키즈·광고·사회·스포츠 메뉴(전세계·대한민국 실시간)를 갱신합니다.
// 실행: YOUTUBE_API_KEY=키 node scripts/update-youtube.mjs [state.json 경로]
// GitHub Actions가 2시간마다 실행합니다. 조회수 기록(state)은 저장소가 아니라 Actions 캐시에 둡니다.
//
// 방법
//  - 영상 메뉴: 유튜브 '인기 급상승'(분야별) 목록에 오른 영상을 모아 2시간마다 조회수를 잽니다.
//    약 24시간 전 기록과의 차이를 '최근 24시간 조회수'로 씁니다. 공개된 지 24시간이 안 된 영상은 지금 조회수 전체가 하루 조회수입니다.
//  - 키즈 메뉴: 키즈 영상은 인기 급상승에 거의 오르지 않으므로, 주요 키즈 채널의 '채널 전체 조회수' 24시간 증가분을 씁니다.
//  - 하루 조회수를 계산할 수 있는 항목이 5개 미만인 메뉴는 바꾸지 않습니다(첫날 등).
// API 한도: 실행 1번에 약 40~60단위 → 하루 약 500~700단위 (무료 한도 10,000단위)
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const RFILE = path.join(root, "data/rankings.js");
const SFILE = process.argv[2] || path.join(root, ".yt-state.json");
const KEY = process.env.YOUTUBE_API_KEY;
const API = "https://www.googleapis.com/youtube/v3/";
const NOW = Date.now();
const H = 3600e3;
const status = { ran: new Date(NOW).toISOString(), units: 0, lists: {}, errors: [] };

if (!KEY) { console.log("::error::YOUTUBE_API_KEY가 없습니다."); process.exit(1); }

// ---------- 설정 ----------
const KR = "KR";
const GLOBAL = ["US", "IN", "BR", "GB"];             // '전세계'는 이 4개 지역 인기 급상승을 합쳐 계산
const CATS = ["0", "17", "25", "1", "24", "22", "20"]; // 전체, 스포츠, 뉴스·정치, 영화·애니, 엔터테인먼트, 인물·블로그, 게임
const INF_CATS = new Set(["1", "22", "23", "24", "26", "28", "19", "15", "27", "20", "2"]);
// 방송사·영화사·대형 음반사 등은 '개인 크리에이터'에서 뺍니다.
const BIG = /\b(KBS|MBC|SBS|JTBC|tvN|TV ?CHOSUN|MBN|ENA|Mnet|Netflix|Disney|Marvel|Pixar|Warner|Sony|Universal|Paramount|HBO|Prime Video|Amazon|Apple TV|NBC|CBS|ABC|FOX|ESPN|BBC|CNN|Star Plus|StarPlus|Zee|Colors|SET India|Sony SAB|T-Series|Goldmines|YRF|Saregama|Sun TV|Vijay|Globo|Telemundo|Univision|Nickelodeon|Cartoon Network|IGN|PlayStation|Xbox|Nintendo|Riot Games|Ubisoft|EA|Rockstar|HYBE|SMTOWN|JYP|YG)\b|채널A|방송|뉴스/i;
const AD = /trailer|teaser|예고편|예고|티저|광고|\bCF\b|\bTVC\b|commercial|\bOfficial Ad\b|캠페인|공익|홍보|드라마|launch film|cinematic|official clip/i;
const KIDS_SEED = [ // 주요 키즈 채널 (처음 기록용, 인기 급상승의 '어린이용' 영상 채널도 자동으로 더해짐)
  "UCbCmjCuTUZos6Inko4u57UQ", // Cocomelon
  "UCcdwLMPsaU2ezNSJU1nFoBQ", // Pinkfong Baby Shark
  "UCJplp5SjeGSdVdwsfb9Q7lQ", // Like Nastya
  "UCvlE5gTbOvjiolFlEm-c_Ow", // Vlad and Niki
  "UCk8GzjMOrta8yxDcKfylJYw", // Kids Diana Show
  "UCBnZ16ahKA2DZ_T5W0FPUXg", // ChuChu TV
];

// ---------- 도우미 ----------
const get = async (p, params) => {
  const q = new URLSearchParams({ ...params, key: KEY });
  const r = await fetch(API + p + "?" + q);
  status.units++;
  const j = await r.json();
  if (!r.ok) throw new Error(`${p} ${params.regionCode || ""}/${params.videoCategoryId || ""}: ${j.error?.message || r.status}`);
  return j;
};
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
const kstStamp = () => { const d = new Date(NOW + 9 * H); return [d.toISOString().slice(0, 10).replaceAll("-", "."), String(d.getUTCHours()).padStart(2, "0")]; };
const addSnap = (o, views) => {
  o.s = (o.s || []).filter(([t]) => NOW - t < 50 * H);
  const last = o.s[o.s.length - 1];
  if (!last || NOW - last[0] > 1.5 * H) o.s.push([NOW, views]); else last[1] = Math.max(last[1], views);
};
// 약 24시간 전(20~30시간 전) 기록과의 차이를 24시간 기준으로 맞춥니다.
const daily = (o, now, pub) => {
  const cand = (o.s || []).filter(([t]) => NOW - t >= 20 * H && NOW - t <= 30 * H);
  if (cand.length) {
    const [t, v] = cand.reduce((a, b) => Math.abs(NOW - b[0] - 24 * H) < Math.abs(NOW - a[0] - 24 * H) ? b : a);
    const d = now - v; if (d < 0) return null;
    return Math.round(d * 24 * H / (NOW - t));
  }
  if (pub && NOW - pub <= 24 * H) return now; // 공개 24시간 이내
  return null;
};

// ---------- 상태 읽기 ----------
let S = { v: {}, ch: {} };
try { S = JSON.parse(await readFile(SFILE, "utf8")); } catch { console.log("이전 기록 없음: 새로 시작합니다."); }
S.v ||= {}; S.ch ||= {};

const src = await readFile(RFILE, "utf8");
const lines = src.split("\n");
const mi = lines.findIndex(l => l.startsWith("window.META="));
const ri = lines.findIndex(l => l.startsWith("window.RANKINGS="));
const META = JSON.parse(lines[mi].slice("window.META=".length).replace(/;\s*$/, ""));
const R = JSON.parse(lines[ri].slice("window.RANKINGS=".length).replace(/;\s*$/, ""));

// ---------- 1. 인기 급상승 수집 ----------
const seenNow = new Set();
for (const region of [KR, ...GLOBAL]) {
  for (const cat of CATS) {
    try {
      const params = { part: "snippet,statistics,status", chart: "mostPopular", regionCode: region, maxResults: 50 };
      if (cat !== "0") params.videoCategoryId = cat;
      const j = await get("videos", params);
      for (const v of j.items || []) {
        const o = S.v[v.id] ||= {};
        o.t = v.snippet.title; o.c = v.snippet.channelTitle; o.ci = v.snippet.channelId;
        o.cat = v.snippet.categoryId; o.k = !!v.status?.madeForKids; o.p = Date.parse(v.snippet.publishedAt) || 0;
        o.r = [...new Set([...(o.r || []), region])];
        o.ls = NOW;
        addSnap(o, Number(v.statistics.viewCount || 0));
        seenNow.add(v.id);
        if (o.k) { const c = S.ch[o.ci] ||= {}; c.t = o.c; c.kid = true; }
      }
    } catch (e) {
      // 일부 지역·분야 조합은 인기 급상승 차트가 없습니다(정상). 그 외 오류만 기록.
      if (!/not supported|notFound|chart/i.test(e.message)) status.errors.push(e.message);
    }
  }
}

// ---------- 2. 최근 본 영상 조회수 다시 재기 ----------
for (const [id, o] of Object.entries(S.v)) if (NOW - (o.ls || 0) > 30 * H) delete S.v[id];
const stale = Object.keys(S.v).filter(id => !seenNow.has(id));
for (const c of chunk(stale, 50)) {
  try {
    const j = await get("videos", { part: "statistics", id: c.join(",") });
    for (const v of j.items || []) addSnap(S.v[v.id], Number(v.statistics.viewCount || 0));
  } catch (e) { status.errors.push(e.message); }
}

// ---------- 3. 키즈 채널 ----------
for (const id of KIDS_SEED) (S.ch[id] ||= {}).kid = true;
for (const m of ["kids-kr", "kids-global"]) for (const it of R[m]?.daily?.items || []) {
  const id = String(it[3]);
  if (id.startsWith("u:")) (S.ch[id.slice(2)] ||= {}).kid = true;
}
// 하루 한 번 검색으로 키즈 채널 후보를 더 찾습니다. '어린이용' 채널로 확인된 것만 남깁니다.
if (NOW - (S.disc || 0) > 22 * H || S.discV !== 2) {
  for (const [region, q, lang] of [[KR, "동요 키즈 어린이", "ko"], [KR, "핑크퐁 아기상어 동요", "ko"], [KR, "뽀로로 타요 애니메이션", "ko"], [KR, "베베핀 콩순이 캐리 키즈", "ko"], ["US", "nursery rhymes kids songs", "en"], ["IN", "kids rhymes cartoon", "en"]]) {
    try {
      const j = await get("search", { part: "snippet", type: "channel", regionCode: region, relevanceLanguage: lang, q, maxResults: 25, order: "viewCount" });
      for (const it of j.items || []) { const id = it.snippet?.channelId || it.id?.channelId; if (id && !S.ch[id]) S.ch[id] = { kid: true, disc: true }; }
    } catch (e) { status.errors.push(e.message); }
  }
  S.disc = NOW; S.discV = 2;
}
for (const c of chunk(Object.keys(S.ch), 50)) {
  try {
    const j = await get("channels", { part: "snippet,statistics,status", id: c.join(",") });
    for (const ch of j.items || []) {
      const o = S.ch[ch.id];
      if (o.disc && !ch.status?.madeForKids) { delete S.ch[ch.id]; continue; }
      o.t = ch.snippet.title; o.co = ch.snippet.country || "";
      addSnap(o, Number(ch.statistics.viewCount || 0));
    }
  } catch (e) { status.errors.push(e.message); }
}

// ---------- 4. 분류와 순위 ----------
const vids = Object.entries(S.v).map(([id, o]) => {
  const now = o.s?.[o.s.length - 1]?.[1] ?? 0;
  return { id, ...o, d: daily(o, now, o.p) };
}).filter(x => x.d != null && x.d > 0);

const kind = x => {
  const txt = `${x.t} ${x.c}`;
  if (x.k) return "kids";
  if (x.cat === "10") return null;          // 음악은 kworb 작업이 담당
  if (x.cat === "17") return "sports";
  if (x.cat === "25") return "society";
  if (AD.test(txt) || (x.cat === "1" && BIG.test(x.c))) return "ad";
  if (INF_CATS.has(x.cat) && !BIG.test(x.c)) return "inf";
  return null;
};
const [day, hh] = kstStamp();
const ASOF = {
  kr: `${day} ${hh}시 기준 · 유튜브 인기 급상승(South Korea) 영상의 최근 24시간 조회수`,
  global: `${day} ${hh}시 기준 · 유튜브 인기 급상승(미국·인도·브라질·영국) 영상의 최근 24시간 조회수`,
  kids: `${day} ${hh}시 기준 · 주요 키즈 채널의 최근 24시간 조회수 (채널 전체)`,
};
const NOTE_V = "유튜브 공식 ‘인기 급상승’ 목록에 오른 영상만 대상으로, 2시간마다 조회수를 재서 최근 24시간 동안 늘어난 조회수로 순위를 매깁니다. 인스타 릴스와 틱톡은 포함되지 않습니다.";
const NOTE_K = "키즈 영상은 인기 급상승에 거의 오르지 않아, 주요 키즈 채널의 채널 전체 조회수가 최근 24시간 동안 늘어난 만큼으로 순위를 매깁니다.";
const LEADS = {
  "inf-kr": "South Korea 유튜브 인기 급상승 영상 중 개인 크리에이터 영상을 최근 24시간 조회수 순으로 모았습니다.",
  "sports-kr": "South Korea 스포츠 영상의 최근 24시간 조회수 순위입니다.",
  "sports-global": "전세계 스포츠 영상 순위. 경기 하이라이트와 스포츠 영상을 최근 24시간 조회수 순으로 모았습니다.",
  "society-kr": "South Korea 정치·경제·사회 뉴스 영상 순위입니다.",
};

const setList = (key, items, asof, note, min = 5) => {
  const D = R[key]?.daily; if (!D) return;
  if (items.length < min) { status.lists[key] = `그대로 둠 (계산된 항목 ${items.length}개)`; return; }
  const keepWhy = D.why && D.whyId && items[0][3] === D.whyId;
  D.asof = asof; D.items = items;
  D.note = note + (keepWhy ? " " + D.why : "");
  if (!keepWhy) { delete D.why; delete D.whyId; }
  delete D.extra;
  if (LEADS[key]) R[key].lead = LEADS[key];
  status.lists[key] = `갱신 ${items.length}개 · 1위 ${items[0][0]} (${items[0][2].toLocaleString("en-US")})`;
};
const vItem = x => [x.t, x.c, x.d, x.id];
for (const m of ["inf", "ad", "society", "sports"]) {
  const pool = vids.filter(x => kind(x) === m);
  const krList = pool.filter(x => x.r?.includes(KR)).sort((a, b) => b.d - a.d).slice(0, 10).map(vItem);
  // 전세계 목록은 미국·인도·브라질·영국 인기 급상승에 오른 영상만 (한국에만 오른 영상 제외)
  const glList = pool.filter(x => x.r?.some(r => GLOBAL.includes(r))).sort((a, b) => b.d - a.d).slice(0, 10).map(vItem);
  setList(`${m}-kr`, krList, ASOF.kr, NOTE_V);
  setList(`${m}-global`, glList, ASOF.global, NOTE_V);
}
const kidsCh = Object.entries(S.ch).filter(([, o]) => o.kid && o.s?.length)
  .map(([id, o]) => ({ id, t: o.t, co: o.co, d: daily(o, o.s[o.s.length - 1][1], 0) }))
  // 채널 전체 조회수는 유튜브가 가끔씩만 갱신해 하루 증가분이 1, 45처럼 엉터리로 나올 수 있어 1만 회 미만은 뺍니다.
  .filter(x => x.d != null && x.d >= 10000).sort((a, b) => b.d - a.d);
const kItem = x => [x.t, "키즈 채널 · 채널 전체", x.d, "u:" + x.id];
setList("kids-kr", kidsCh.filter(x => x.co === "KR").slice(0, 10).map(kItem), ASOF.kids, NOTE_K, 3);
setList("kids-global", kidsCh.slice(0, 10).map(kItem), ASOF.kids, NOTE_K);

// ---------- 5. META ----------
const asofDate = s => { const m = String(s || "").match(/(20\d\d)\.(\d\d)\.(\d\d)/); return m ? `${m[1]}-${m[2]}-${m[3]}` : null; };
const ds = Object.values(R).map(v => asofDate(v.daily?.asof)).filter(Boolean).sort();
META.updated = new Date(NOW + 9 * H).toISOString().slice(0, 10);
if (ds.length) { META.dataFrom = ds[0]; META.dataTo = ds[ds.length - 1]; }
status.meta = META;
status.tracked = { videos: Object.keys(S.v).length, withDaily: vids.length, kidsChannels: Object.keys(S.ch).length };

lines[mi] = "window.META=" + JSON.stringify(META).replace(/":/g, '": ').replace(/,"/g, ', "') + ";";
lines[ri] = "window.RANKINGS=" + JSON.stringify(R) + ";";
await writeFile(RFILE, lines.join("\n"));
await writeFile(SFILE, JSON.stringify(S));
await writeFile(path.join(root, "data/youtube-status.json"), JSON.stringify(status, null, 1) + "\n");
console.log(JSON.stringify(status, null, 1));
if (status.errors.length) console.log("::warning::" + status.errors.slice(0, 5).join(" / "));
