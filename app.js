/* 공식자료 관계망 — 정적 웹앱 (빌드 도구 없음)
 * 데이터: data/*.json (tools/build_data.py가 만듦)
 * 사람이 고친 관계: data/edits.json  ← 웹에서 GitHub API로 저장
 */
"use strict";
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

const LEVEL = { 법: { name: "법률", color: "var(--law)", hex: "#2563eb" },
  령: { name: "시행령", color: "var(--dec)", hex: "#16a34a" },
  규칙: { name: "시행규칙", color: "var(--rule)", hex: "#ea580c" },
  고시: { name: "고시·기준", color: "var(--notice)", hex: "#7c3aed" },
  참고: { name: "참고자료", color: "var(--ref)", hex: "#64748b" } };
const ETYPES = {
  위임근거: { hex: "#2563eb", on: true, help: "시행령·시행규칙 조문이 법(영) 조문을 근거로 함" },
  하위법령: { hex: "#0f172a", on: true, help: "시행령→법, 시행규칙→시행령 (문서 단위)" },
  인용: { hex: "#7c3aed", on: true, help: "「다른 법령」 제n조를 인용" },
  별표: { hex: "#94a3b8", on: true, help: "조문 → 별표" },
  서식: { hex: "#cbd5e1", on: false, help: "조문 → 별지 서식" },
  의무근거: { hex: "#dc2626", on: true, help: "의무목록 → 근거 조문" },
  내부참조: { hex: "#d1d5db", on: false, help: "같은 법령 안의 다른 조 (많음)" },
  사용자: { hex: "#0d9488", on: true, help: "직접 추가한 선 (종류 이름은 자유)" },
};
const USER_TYPES = ["관련", "근거", "위임근거", "인용", "별표", "서식", "의무근거", "참조", "선후(먼저→나중)"];
const SHORT = { "화재의 예방 및 안전관리에 관한 법률": "화재예방법", "소방시설 설치 및 관리에 관한 법률": "소방시설법",
  "화학물질의 등록 및 평가 등에 관한 법률": "화평법", "건축물의 피난ㆍ방화구조 등의 기준에 관한 규칙": "피난방화규칙",
  "건축물의 설비기준 등에 관한 규칙": "설비기준규칙", "고압가스 안전관리법": "고압가스법", "승강기 안전관리법": "승강기법",
  "공공기관의 소방안전관리에 관한 규정": "공공기관소방규정", "전기설비 검사 및 점검의 방법·절차 등에 관한 고시": "검사점검고시",
  "전기안전관리자의 직무에 관한 고시": "직무고시", "전기설비 원격감시 및 제어 기능에 관한 고시": "원격감시고시" };
const LS = { cfg: "lawgraph.cfg", draft: "lawgraph.draft", types: "lawgraph.types" };

const S = { docs: new Map(), arts: new Map(), obs: new Map(), auto: [], edits: null, draft: null,
  edges: [], adj: new Map(), docAgg: [], texts: {}, focus: null, cy: null, meta: {} };

/* ---------- 데이터 읽기 ---------- */
async function getJSON(p) { const r = await fetch(p, { cache: "no-cache" }); if (!r.ok) throw new Error(p + " " + r.status); return r.json(); }
async function load() {
  const [docs, arts, auto, obs, edits, meta] = await Promise.all(["documents", "articles", "edges_auto", "obligations", "edits", "meta"]
    .map(n => getJSON(`data/${n}.json`).catch(() => n === "edits" ? emptyEdits() : n === "meta" ? {} : [])));
  docs.forEach(d => S.docs.set(d.id, d));
  arts.forEach(a => S.arts.set(a.id, a));
  obs.forEach(o => S.obs.set(o.id, o));
  S.auto = auto; S.meta = meta;
  S.remoteEdits = normEdits(edits);
  const dr = JSON.parse(localStorage.getItem(LS.draft) || "null");
  S.draft = dr && dr.ops && dr.ops.length ? dr : null;
  S.edits = S.draft ? mergeEdits(S.remoteEdits, S.draft) : clone(S.remoteEdits);
  const ty = JSON.parse(localStorage.getItem(LS.types) || "null");
  if (ty) Object.keys(ETYPES).forEach(k => { if (k in ty) ETYPES[k].on = ty[k]; });
  rebuild();
}
const emptyEdits = () => ({ nodes: [], edges: [], hidden: [], changed: {} });
const clone = o => JSON.parse(JSON.stringify(o));
function normEdits(e) { e = Object.assign(emptyEdits(), e || {}); e.changed = e.changed || {}; return e; }

/* ---------- 노드 정보 ---------- */
const shortFam = f => SHORT[f] || (f.length > 12 ? f.slice(0, 11) + "…" : f);
function lvlSuffix(l) { return { 법: "", 령: " 시행령", 규칙: " 시행규칙" }[l] ?? ""; }
function noLabel(no) { return no.startsWith("별표") ? `[별표 ${no.slice(2)}]` : no.startsWith("별지") ? `[별지 제${no.slice(2)}호서식]` : `제${no.replace("의", "조의").replace(/^(\d+)$/, "$1조")}`; }
function node(id) {
  if (id.startsWith("L:")) {
    const a = S.arts.get(id); if (!a) return null; const d = S.docs.get(a.doc);
    return { id, kind: "art", a, d, level: d.level, color: LEVEL[d.level].hex,
      label: `${shortFam(d.family)}${lvlSuffix(d.level)} ${noLabel(a.no)}`, title: a.title,
      gl: `${shortFam(d.family)}${d.level === "법" ? "" : "·" + (d.level === "령" ? "령" : d.level === "규칙" ? "규칙" : "")}\n${noLabel(a.no)} ${a.title.slice(0, 10)}`,
      shape: a.no.startsWith("별") ? "round-rectangle" : "ellipse" };
  }
  if (id.startsWith("D:")) {
    const d = S.docs.get(id); if (!d) return null;
    return { id, kind: "doc", d, level: d.level, color: LEVEL[d.level].hex, label: d.title, title: LEVEL[d.level].name,
      gl: `${shortFam(d.family)}${lvlSuffix(d.level)}`, shape: "round-rectangle" };
  }
  if (id.startsWith("O:")) {
    const o = S.obs.get(id); if (!o) return null;
    return { id, kind: "ob", o, color: "#dc2626", label: `${o.code} ${o.title}`, title: o.field, gl: `${o.code}\n${o.title.slice(0, 12)}`, shape: "diamond" };
  }
  if (id.startsWith("U:")) {
    const u = S.edits.nodes.find(n => n.id === id); if (!u) return null;
    return { id, kind: "user", u, color: "#0d9488", label: u.label, title: "주제 노드", gl: u.label, shape: "star" };
  }
  return null;
}

/* ---------- 관계 합치기 ---------- */
function rebuild() {
  const hid = new Set(S.edits.hidden);
  S.edges = [];
  for (const e of S.auto) {
    const ch = S.edits.changed[e.id];
    S.edges.push({ ...e, origin: "auto", hidden: hid.has(e.id), utype: ch?.type, note: ch?.note || "" });
  }
  for (const e of S.edits.edges) S.edges.push({ ...e, origin: "manual", count: 1 });
  S.adj = new Map();
  const put = (k, e) => { if (!S.adj.has(k)) S.adj.set(k, []); S.adj.get(k).push(e); };
  for (const e of S.edges) { if (!node(e.from) || !node(e.to)) continue; put(e.from, e); put(e.to, e); }
  // 문서 단위 묶음
  const agg = new Map();
  const docOf = id => id.startsWith("L:") ? S.arts.get(id)?.doc : id.startsWith("D:") ? id : id;
  for (const e of S.edges) {
    if (e.hidden || !typeOn(e)) continue;
    const a = docOf(e.from), b = docOf(e.to);
    if (!a || !b || a === b) continue;
    const k = a + ">" + b;
    const g = agg.get(k) || { from: a, to: b, count: 0, types: new Set(), manual: false };
    g.count += e.count || 1; g.types.add(shownType(e)); if (e.origin === "manual") g.manual = true;
    agg.set(k, g);
  }
  S.docAgg = [...agg.values()];
  updateStatus();
}
const shownType = e => e.origin === "manual" ? e.type : (e.utype || e.type);
const typeKey = e => e.origin === "manual" ? "사용자" : e.type;
const typeOn = e => (ETYPES[typeKey(e)] || ETYPES.사용자).on;
const edgeHex = e => e.origin === "manual" ? ETYPES.사용자.hex : (ETYPES[e.type]?.hex || "#999");

/* ---------- 수정 기록 (초안) ---------- */
function op(o) {
  S.draft = S.draft || { ops: [], nodes: [], edges: [], hidden: [], unhidden: [], changed: {}, deleted: [] };
  const d = S.draft; d.ops.push(o.t);
  if (o.t === "addEdge") { d.edges.push(o.e); S.edits.edges.push(o.e); }
  if (o.t === "addNode") { d.nodes.push(o.n); S.edits.nodes.push(o.n); }
  if (o.t === "editEdge") { // 수동 선 수정
    const i = S.edits.edges.findIndex(x => x.id === o.e.id); if (i >= 0) S.edits.edges[i] = o.e;
    const j = d.edges.findIndex(x => x.id === o.e.id); if (j >= 0) d.edges[j] = o.e; else d.edges.push(o.e);
  }
  if (o.t === "editNode") {
    const i = S.edits.nodes.findIndex(x => x.id === o.n.id); if (i >= 0) S.edits.nodes[i] = o.n;
    const j = d.nodes.findIndex(x => x.id === o.n.id); if (j >= 0) d.nodes[j] = o.n; else d.nodes.push(o.n);
  }
  if (o.t === "delete") { // 수동 선/노드 삭제
    d.deleted.push(o.id);
    S.edits.edges = S.edits.edges.filter(x => x.id !== o.id && x.from !== o.id && x.to !== o.id);
    S.edits.nodes = S.edits.nodes.filter(x => x.id !== o.id);
    d.edges = d.edges.filter(x => x.id !== o.id && x.from !== o.id && x.to !== o.id);
    d.nodes = d.nodes.filter(x => x.id !== o.id);
  }
  if (o.t === "hide") { S.edits.hidden.push(o.id); d.hidden.push(o.id); d.unhidden = d.unhidden.filter(x => x !== o.id); }
  if (o.t === "unhide") { S.edits.hidden = S.edits.hidden.filter(x => x !== o.id); d.hidden = d.hidden.filter(x => x !== o.id); d.unhidden.push(o.id); }
  if (o.t === "change") { S.edits.changed[o.id] = o.c; d.changed[o.id] = o.c; }
  localStorage.setItem(LS.draft, JSON.stringify(d));
  rebuild(); redraw(); renderDetail(); renderList();
}
function mergeEdits(remote, d) {
  const r = clone(normEdits(remote)); const del = new Set(d.deleted || []);
  const byId = (arr, add) => { const m = new Map(arr.map(x => [x.id, x])); add.forEach(x => m.set(x.id, x)); return [...m.values()]; };
  r.nodes = byId(r.nodes, d.nodes || []).filter(x => !del.has(x.id));
  r.edges = byId(r.edges, d.edges || []).filter(x => !del.has(x.id) && !del.has(x.from) && !del.has(x.to));
  const un = new Set(d.unhidden || []);
  r.hidden = [...new Set([...r.hidden, ...(d.hidden || [])])].filter(x => !un.has(x));
  r.changed = Object.assign({}, r.changed, d.changed || {});
  return r;
}
function updateStatus() {
  const n = S.draft?.ops.length || 0, st = $("#status");
  st.textContent = n ? `저장 안 한 수정 ${n}건` : `조문 ${S.arts.size.toLocaleString()} · 관계 ${S.edges.length.toLocaleString()}`;
  st.classList.toggle("dirty", !!n);
}

/* ---------- GitHub 저장 ---------- */
const cfg = () => Object.assign({ repo: guessRepo(), branch: "main", token: "" }, JSON.parse(localStorage.getItem(LS.cfg) || "{}"));
function guessRepo() { const h = location.hostname; if (h.endsWith(".github.io")) return h.split(".")[0] + "/" + (location.pathname.split("/")[1] || ""); return ""; }
const b64enc = s => { const u = new TextEncoder().encode(s); let b = ""; for (let i = 0; i < u.length; i += 0x8000) b += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(b); };
const b64dec = s => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, "")), c => c.charCodeAt(0)));
async function saveGitHub() {
  if (!S.draft?.ops.length) { toast("저장할 수정이 없습니다."); return; }
  const c = cfg();
  if (!c.repo || !c.token) { openSettings(); toast("저장소와 토큰을 먼저 넣어주세요."); return; }
  const url = `https://api.github.com/repos/${c.repo}/contents/data/edits.json`;
  const H = { Authorization: `Bearer ${c.token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  $("#status").textContent = "저장 중…";
  try {
    let sha, remote = emptyEdits();
    const g = await fetch(`${url}?ref=${encodeURIComponent(c.branch)}`, { headers: H, cache: "no-store" });
    if (g.ok) { const j = await g.json(); sha = j.sha; remote = normEdits(JSON.parse(b64dec(j.content))); }
    else if (g.status !== 404) throw new Error(`읽기 실패 ${g.status}`);
    const merged = mergeEdits(remote, S.draft);
    const cnt = S.draft.ops.reduce((m, t) => (m[t] = (m[t] || 0) + 1, m), {});
    const msg = "관계망 수정: " + Object.entries(cnt).map(([k, v]) => ({ addEdge: "선 추가", addNode: "노드 추가", editEdge: "선 수정", editNode: "노드 수정", delete: "삭제", hide: "숨김", unhide: "복원", change: "자동선 수정" }[k] + " " + v)).join(", ");
    const body = { message: msg, content: b64enc(JSON.stringify(merged, null, 1) + "\n"), branch: c.branch };
    if (sha) body.sha = sha;
    const p = await fetch(url, { method: "PUT", headers: H, body: JSON.stringify(body) });
    if (!p.ok) { const t = await p.text(); throw new Error(`저장 실패 ${p.status}: ${t.slice(0, 160)}`); }
    S.remoteEdits = merged; S.edits = clone(merged); S.draft = null; localStorage.removeItem(LS.draft);
    rebuild(); redraw(); renderDetail(); renderList();
    toast("GitHub에 저장했습니다. 사이트 반영까지 1~2분 걸릴 수 있습니다.");
  } catch (err) { updateStatus(); toast(String(err.message || err)); }
}
function toast(msg) {
  let t = $("#toast"); if (!t) { t = document.createElement("div"); t.id = "toast";
    t.style.cssText = "position:fixed;left:50%;bottom:72px;transform:translateX(-50%);background:#111827;color:#fff;padding:10px 14px;border-radius:10px;z-index:99;max-width:90vw;font-size:13px;box-shadow:0 6px 20px rgba(0,0,0,.3)";
    document.body.appendChild(t); }
  t.textContent = msg; t.style.display = "block"; clearTimeout(t._h); t._h = setTimeout(() => t.style.display = "none", 4000);
}

/* ---------- 검색 ---------- */
let INDEX = null;
function buildIndex() {
  INDEX = [];
  for (const a of S.arts.values()) { const d = S.docs.get(a.doc);
    INDEX.push({ id: a.id, h: `${d.family} ${shortFam(d.family)} ${d.title} ${noLabel(a.no)} ${a.no} ${a.title}`.toLowerCase(), t: a.title.toLowerCase(),
      k: [a.no, noLabel(a.no).replace(/^제/, ""), a.no.replace(/^(별표|별지)/, "$1 ")] }); }
  for (const d of S.docs.values()) INDEX.push({ id: d.id, h: `${d.title} ${shortFam(d.family)} ${LEVEL[d.level].name}`.toLowerCase(), t: d.title.toLowerCase(), w: 2 });
  for (const o of S.obs.values()) INDEX.push({ id: o.id, h: `${o.code} ${o.title} ${o.field} ${o.trigger} 의무`.toLowerCase(), t: o.title.toLowerCase(), w: 1 });
}
function search(q, n = 40) {
  q = q.trim().toLowerCase(); if (!q) return [];
  const toks = q.split(/\s+/).map(t => t.replace(/^제/, ""));
  const out = [];
  const users = S.edits.nodes.map(u => ({ id: u.id, h: (u.label + " " + (u.note || "")).toLowerCase(), t: u.label.toLowerCase(), w: 3 }));
  for (const x of users.concat(INDEX)) {
    if (toks.every(t => x.h.includes(t))) out.push([(x.w || 0) + toks.filter(t => x.t.includes(t)).length * 2
      + (x.k && toks.some(t => x.k.includes(t) || x.k.includes(t.replace(/조$/, "")))) * 5, x.id]);
  }
  return out.sort((a, b) => b[0] - a[0]).slice(0, n).map(x => x[1]);
}
function resRow(id, cls = "res") { const n = node(id); if (!n) return "";
  const sub = n.kind === "art" ? n.d.title + (n.a.deleted ? " · 삭제된 조" : "") : n.kind === "doc" ? "문서 · " + LEVEL[n.level].name : n.kind === "ob" ? "의무 · " + n.o.field : "주제 노드";
  return `<div class="${cls}" data-id="${esc(id)}"><span class="dot" style="background:${n.color};display:inline-block;margin-right:6px"></span>${esc(n.kind === "art" ? n.label + " " + n.title : n.label)}<small>${esc(sub)}</small></div>`; }

/* ---------- 목록 ---------- */
let TAB = "docs", OPEN_DOC = null;
function renderList() {
  const L = $("#list"); let h = "";
  if (TAB === "docs") {
    const by = {};
    for (const d of S.docs.values()) (by[d.field] = by[d.field] || []).push(d);
    for (const [f, ds] of Object.entries(by)) {
      h += `<div class="group">${esc(f)}</div>`;
      for (const d of ds) {
        const n = S.adj.get(d.id)?.length || 0, cnt = [...S.arts.values()].filter(a => a.doc === d.id).length;
        const cur = d.versions.find(v => v.current) || d.versions[0];
        h += `<div class="item ${S.focus === d.id ? "on" : ""}" data-id="${esc(d.id)}"><span class="dot" style="background:${LEVEL[d.level].hex}"></span>
          <div>${esc(d.title)}<br><small>${LEVEL[d.level].name}${cur.date ? " · " + cur.date.replace(/(\d{4})(\d\d)(\d\d)/, "$1.$2.$3") : ""}${cnt ? " · " + cnt + "개 조" : " · 조문 없음"}${d.versions.length > 1 ? " · 판 " + d.versions.length + "개" : ""}</small></div></div>`;
      }
    }
  } else if (TAB === "obs") {
    const by = {};
    for (const o of S.obs.values()) (by[o.field] = by[o.field] || []).push(o);
    for (const [f, os] of Object.entries(by)) { h += `<div class="group">${esc(f)}</div>`; os.forEach(o => h += resRow(o.id, "item" + (S.focus === o.id ? " on" : ""))); }
  } else {
    h += `<div style="padding:10px"><button id="lsAddNode" style="width:100%">＋ 주제 노드 만들기</button></div>`;
    if (!S.edits.nodes.length) h += `<div class="empty">아직 만든 주제 노드가 없습니다.<br>예: "클린룸", "칠러", "선임신고 모음"</div>`;
    S.edits.nodes.forEach(u => h += resRow(u.id, "item" + (S.focus === u.id ? " on" : "")));
    const mine = S.edits.edges.length;
    h += `<div class="group">직접 추가한 선 ${mine}개 · 숨긴 자동선 ${S.edits.hidden.length}개</div>`;
  }
  L.innerHTML = h;
  $("#lsAddNode")?.addEventListener("click", () => openNode());
}

/* ---------- 관계망 그리기 ---------- */
function initCy() {
  S.cy = cytoscape({ container: $("#cy"), wheelSensitivity: 0.25, minZoom: 0.15, maxZoom: 3,
    style: [
      { selector: "node", style: { "background-color": "data(color)", label: "data(gl)", "font-size": 9, "text-wrap": "wrap", "text-max-width": 110,
        "text-valign": "bottom", "text-margin-y": 3, color: "#334155", width: 18, height: 18, shape: "data(shape)",
        "text-background-color": "#fff", "text-background-opacity": .75, "text-background-padding": 1 } },
      { selector: "node[kind='doc']", style: { width: "mapData(size,0,300,26,60)", height: "mapData(size,0,300,26,60)", "font-size": 10, "font-weight": 600 } },
      { selector: "node.focus", style: { width: 30, height: 30, "border-width": 4, "border-color": "#facc15", "font-size": 11, "font-weight": 700, "z-index": 9 } },
      { selector: "node.hop2", style: { opacity: .75 } },
      { selector: "edge", style: { width: "mapData(count,1,20,1.2,5)", "line-color": "data(color)", "target-arrow-color": "data(color)",
        "target-arrow-shape": "triangle", "arrow-scale": .8, "curve-style": "bezier", opacity: .85 } },
      { selector: "edge[manual]", style: { "line-style": "solid", width: 3 } },
      { selector: "edge[dashed]", style: { "line-style": "dashed" } },
      { selector: "edge:selected", style: { label: "data(lbl)", "font-size": 9, "text-background-color": "#fff", "text-background-opacity": 1 } },
    ] });
  S.cy.on("tap", "node", ev => go(ev.target.id()));
  S.cy.on("tap", "edge", ev => ev.target.select());
}
function cyNode(id, extra = {}) { const n = node(id); if (!n) return null;
  return { group: "nodes", data: { id, gl: n.gl, color: n.color, shape: n.shape, kind: n.kind, size: extra.size || 0 }, classes: extra.cls || "" }; }
function redraw() {
  if (!S.cy) return;
  const f = S.focus;
  const els = [];
  let title = "";
  if (!f || f.startsWith("D:")) {
    // 문서 지도: 전체 또는 한 문서 중심
    const keep = new Set();
    const aggs = S.docAgg.filter(g => !f || g.from === f || g.to === f);
    aggs.forEach(g => { keep.add(g.from); keep.add(g.to); });
    if (f) keep.add(f);
    const size = id => [...S.arts.values()].filter(a => a.doc === id).length;
    keep.forEach(id => { const x = cyNode(id, { size: id.startsWith("D:") ? size(id) : 0, cls: id === f ? "focus" : "" }); if (x) els.push(x); });
    aggs.forEach(g => els.push({ group: "edges", data: { id: "g:" + g.from + ">" + g.to, source: g.from, target: g.to, count: g.count,
      color: g.manual ? ETYPES.사용자.hex : (ETYPES[[...g.types][0]]?.hex || "#94a3b8"), lbl: [...g.types].join("·") + " " + g.count } }));
    const nd = [...keep].filter(x => x.startsWith("D:")).length, no = keep.size - nd;
    title = f ? `문서 중심: ${node(f).label} — 연결 ${keep.size - 1}개` : `전체 지도 — 문서 ${nd}개 · 의무 ${no}개 (관계 없는 참고자료는 목록에만)`;
  } else {
    const depth = +$("#depth").value;
    const dist = new Map([[f, 0]]); let frontier = [f]; const used = [];
    for (let d = 1; d <= depth; d++) {
      const next = [];
      for (const id of frontier) for (const e of S.adj.get(id) || []) {
        if (e.hidden || !typeOn(e)) continue;
        const o = e.from === id ? e.to : e.from;
        used.push(e);
        if (!dist.has(o)) { if (dist.size >= 160) continue; dist.set(o, d); next.push(o); }
      }
      frontier = next;
    }
    dist.forEach((d, id) => { const x = cyNode(id, { cls: d === 0 ? "focus" : d === 2 ? "hop2" : "" }); if (x) els.push(x); });
    const seen = new Set();
    used.forEach(e => { if (!dist.has(e.from) || !dist.has(e.to) || seen.has(e.id)) return; seen.add(e.id);
      const data = { id: "e:" + e.id, source: e.from, target: e.to, count: e.count || 1, color: edgeHex(e), lbl: shownType(e) + (e.note ? ": " + e.note : "") };
      if (e.origin === "manual") data.manual = 1; if (e.type === "인용") data.dashed = 1;
      els.push({ group: "edges", data }); });
    title = `${node(f).label} — ${dist.size - 1}개 연결${dist.size >= 160 ? " (160개까지만 표시)" : ""}`;
  }
  S.cy.elements().remove(); S.cy.add(els);
  const lay = (!f || f.startsWith("D:"))
    ? { name: "cose", animate: false, nodeRepulsion: 9000, idealEdgeLength: 90, padding: 40 }
    : { name: "concentric", animate: false, minNodeSpacing: 70, spacingFactor: 1.1, padding: 50,
        concentric: n => n.hasClass("focus") ? 3 : n.hasClass("hop2") ? 1 : 2, levelWidth: () => 1 };
  S.cy.layout(lay).run(); fitCap();
  $("#gtitle").textContent = title;
  renderLegend();
}
function fitCap() { S.cy.fit(undefined, 40); if (S.cy.zoom() > 1.3) { S.cy.zoom(1.3); S.cy.center(); } }
function renderLegend() {
  $("#legend").innerHTML = Object.entries(LEVEL).slice(0, 4).map(([k, v]) => `<span><i style="background:${v.hex};border-radius:50%"></i>${v.name}</span>`).join("")
    + `<span><i style="background:#dc2626;transform:rotate(45deg)"></i>의무</span><span><i style="background:#0d9488"></i>주제·직접 추가</span>`;
}

/* ---------- 상세 ---------- */
async function loadText(d) { if (!d.text) return null; if (!S.texts[d.text]) S.texts[d.text] = await getJSON(`data/text/${d.text}.json`).catch(() => ({})); return S.texts[d.text]; }
function relList(id) {
  const es = (S.adj.get(id) || []).slice().sort((a, b) => (a.hidden - b.hidden) || shownType(a).localeCompare(shownType(b)));
  if (!es.length) return `<div class="help">연결된 관계가 없습니다.</div>`;
  const showInner = ETYPES.내부참조.on;
  let h = "", inner = 0;
  for (const e of es) {
    if (e.type === "내부참조" && e.origin === "auto" && !showInner) { inner++; continue; }
    const out = e.from === id, o = node(out ? e.to : e.from); if (!o) continue;
    h += `<div class="rel ${e.hidden ? "hid" : ""}"><span class="t" style="background:${edgeHex(e)}">${out ? "→" : "←"} ${esc(shownType(e))}</span>
      <div class="lbl" data-go="${esc(o.id)}">${esc(o.kind === "art" ? o.label : o.label)}<small>${esc(o.kind === "art" ? o.title : o.title)}${e.note ? " · 📝 " + esc(e.note) : ""}${e.origin === "auto" && e.count > 1 ? " · " + e.count + "회" : ""}</small></div>
      <button class="ghost" data-edit="${esc(e.id)}" title="종류·메모 수정">✎</button>
      ${e.origin === "manual" ? `<button class="ghost danger" data-del="${esc(e.id)}" title="삭제">🗑</button>`
        : e.hidden ? `<button class="ghost" data-unhide="${esc(e.id)}" title="다시 보이기">↺</button>` : `<button class="ghost" data-hide="${esc(e.id)}" title="숨기기(잘못 연결된 자동선)">🙈</button>`}</div>`;
  }
  if (inner) h += `<div class="help" style="margin-top:6px">같은 법령 안 참조 ${inner}개는 숨김 ("관계 종류"에서 켜기)</div>`;
  return h;
}
function fmtDate(s) { return s ? s.replace(/(\d{4})(\d\d)(\d\d)/, "$1.$2.$3") : ""; }
async function renderDetail() {
  const D = $("#detail"), id = S.focus;
  if (!id) { D.innerHTML = `<div class="empty">왼쪽 목록이나 검색에서 법령·조문을 고르세요.<br>관계망의 점을 누르면 여기 내용이 나옵니다.<br><br><small>${esc(S.meta.built ? "데이터 생성 " + S.meta.built : "")}</small></div>`; return; }
  const n = node(id); if (!n) { D.innerHTML = `<div class="empty">찾을 수 없는 항목입니다.</div>`; return; }
  let h = `<span class="badge" style="background:${n.color};color:#fff">${esc(n.kind === "art" ? LEVEL[n.level].name : n.kind === "doc" ? "문서" : n.kind === "ob" ? "의무" : "주제 노드")}</span>`;
  const addBtn = `<button id="dAddEdge">＋ 선 추가</button>`;
  if (n.kind === "art") {
    const a = n.a, d = n.d, cur = d.versions.find(v => v.current) || d.versions[0];
    h += `<h2>${esc(noLabel(a.no))} ${esc(a.title)}</h2>
      <div class="meta">${esc(d.title)} · ${esc(cur.file.split("/").pop())} <b>${a.page}쪽</b>${a.deleted ? ' · <span class="badge warn">삭제된 조</span>' : ""}
      ${a.other_versions?.length ? `<br><span class="badge warn">다른 판(${a.other_versions.map(fmtDate).join(", ")})에도 있음 — 내용 비교 필요</span>` : ""}
      ${a.only_in ? `<br><span class="badge warn">${fmtDate(a.only_in)} 시행판에만 있음</span>` : ""}</div>
      <div class="box"><h3>본문 <span class="help">원본: 공식자료/${esc(cur.file)}</span></h3><div class="body" id="dBody">불러오는 중…</div></div>
      <div class="box"><h3>연결 ${addBtn}</h3>${relList(id)}</div>`;
    D.innerHTML = h;
    loadText(d).then(t => { const b = $("#dBody"); if (b && S.focus === id) b.textContent = (t && t[a.no]) || "본문 없음 (별표는 그림으로 된 쪽이 많아 원본 PDF를 보세요)"; });
  } else if (n.kind === "doc") {
    const d = n.d, arts = [...S.arts.values()].filter(a => a.doc === id);
    h += `<h2>${esc(d.title)}</h2><div class="meta">${LEVEL[d.level].name} · ${esc(d.field)}</div>
      <div class="box"><h3>판(버전)</h3>${d.versions.map(v => `<div class="meta">${v.current ? "✅ 시행 중" : v.date > (S.meta.built || "").replace(/\D/g, "").slice(0, 8) ? "⏳ 시행 예정" : "📁 이전 판"} ${fmtDate(v.date)} ${esc(v.no || "")} · ${v.pages}쪽${v.also?.length ? " · " + v.also.join("/") + " 있음" : ""}${v.articles === false ? " · 조문 추출 안 함" : ""}<br><small>공식자료/${esc(v.file)}</small></div>`).join("")}</div>
      <div class="box"><h3>문서 연결 ${addBtn}</h3>${relList(id)}</div>
      <div class="box"><h3>조문 ${arts.length}개</h3><input id="dFilter" placeholder="이 문서 안에서 찾기">
      <div id="dArts" style="margin-top:6px">${arts.map(a => `<div class="rel" data-t="${esc((noLabel(a.no) + " " + a.title).toLowerCase())}"><div class="lbl" data-go="${esc(a.id)}">${esc(noLabel(a.no))} ${esc(a.title)}<small>${a.page}쪽 · 연결 ${(S.adj.get(a.id) || []).filter(e => e.type !== "내부참조").length}</small></div></div>`).join("")}</div></div>`;
    D.innerHTML = h;
    $("#dFilter").addEventListener("input", ev => { const q = ev.target.value.trim().toLowerCase(); document.querySelectorAll("#dArts .rel").forEach(r => r.style.display = !q || r.dataset.t.includes(q) ? "" : "none"); });
  } else if (n.kind === "ob") {
    const o = n.o;
    h += `<h2>${esc(o.code)} ${esc(o.title)}</h2>
      <div class="box kv"><b>분야</b><span>${esc(o.field)}</span><b>트리거</b><span>${esc(o.trigger)}</span><b>기한</b><span>${esc(o.deadline)}</span>
      <b>제출처</b><span>${esc(o.submit || "-")}</span><b>서식</b><span>${esc(o.form || "-")}</span><b>근거</b><span>${esc(o.basis)}</span></div>
      <div class="box"><h3>근거 조문 ${addBtn}</h3>${relList(id)}</div>`;
    D.innerHTML = h;
  } else {
    const u = n.u;
    h += `<h2>${esc(u.label)}</h2><div class="meta">${esc(u.note || "")}</div>
      <div style="display:flex;gap:6px;margin:8px 0"><button id="dEditNode">✎ 이름·메모</button><button id="dDelNode" class="danger">🗑 노드 삭제</button></div>
      <div class="box"><h3>연결 ${addBtn}</h3>${relList(id)}</div>`;
    D.innerHTML = h;
    $("#dEditNode").onclick = () => openNode(u);
    $("#dDelNode").onclick = () => { if (confirm(`"${u.label}" 노드와 연결된 선을 지울까요? (저장 전에는 되돌릴 수 있음: 설정 → 수정 버리기)`)) { op({ t: "delete", id: u.id }); go(null); } };
  }
  $("#dAddEdge")?.addEventListener("click", () => openEdge({ from: id }));
}

/* ---------- 선 추가/수정 창 ---------- */
let EDGE = null;
function fillTypes(sel, cur) {
  const opts = USER_TYPES.includes(cur) || !cur ? USER_TYPES : [cur, ...USER_TYPES];
  sel.innerHTML = opts.map(t => `<option ${t === cur ? "selected" : ""}>${esc(t)}</option>`).join("") + `<option value="__other">직접 입력…</option>`;
}
function openEdge(o) {
  EDGE = o; // {from, to?, edit?: edge}
  const dl = $("#dlgEdge"), e = o.edit;
  $("#edgeTitle").textContent = e ? (e.origin === "auto" ? "자동 관계 수정 (종류·메모)" : "관계 수정") : "관계(선) 추가";
  $("#eFrom").innerHTML = resRow(o.from, "x");
  $("#eSwap").hidden = !!e;
  const toSet = !!o.to;
  $("#eTo").hidden = !toSet; $("#eTo").innerHTML = toSet ? resRow(o.to, "x") : "";
  $("#eToQ").hidden = !!e; $("#eToQ").value = ""; $("#eToPick").innerHTML = "";
  fillTypes($("#eType"), e ? shownType(e) : "관련");
  $("#eTypeOther").hidden = true; $("#eTypeOther").value = "";
  $("#eNote").value = e?.note || "";
  dl.showModal();
}
function edgeOk() {
  const o = EDGE; let type = $("#eType").value; if (type === "__other") type = $("#eTypeOther").value.trim() || "관련";
  const note = $("#eNote").value.trim();
  if (o.edit) {
    const e = o.edit;
    if (e.origin === "auto") op({ t: "change", id: e.id, c: { type: type === e.type ? undefined : type, note } });
    else op({ t: "editEdge", e: { id: e.id, from: e.from, to: e.to, type, note, created: e.created, updated: new Date().toISOString().slice(0, 10) } });
  } else {
    if (!o.to) { toast("도착할 항목을 골라주세요."); return; }
    if (o.to === o.from) { toast("같은 항목끼리는 연결할 수 없습니다."); return; }
    op({ t: "addEdge", e: { id: "m:" + Date.now().toString(36), from: o.from, to: o.to, type, note, created: new Date().toISOString().slice(0, 10) } });
  }
  $("#dlgEdge").close();
}
function openNode(u) {
  $("#nodeTitle").textContent = u ? "주제 노드 수정" : "주제 노드 만들기";
  $("#nLabel").value = u?.label || ""; $("#nNote").value = u?.note || "";
  $("#nOk").onclick = () => {
    const label = $("#nLabel").value.trim(); if (!label) { toast("이름을 넣어주세요."); return; }
    if (u) op({ t: "editNode", n: { ...u, label, note: $("#nNote").value.trim() } });
    else { const n = { id: "U:" + Date.now().toString(36), label, note: $("#nNote").value.trim(), created: new Date().toISOString().slice(0, 10) };
      op({ t: "addNode", n }); go(n.id); }
    $("#dlgNode").close();
  };
  $("#dlgNode").showModal();
}

/* ---------- 설정 ---------- */
function openSettings() {
  const c = cfg();
  $("#sRepo").value = c.repo; $("#sBranch").value = c.branch; $("#sToken").value = c.token;
  $("#sHidden").innerHTML = S.edits.hidden.map(id => { const e = S.edges.find(x => x.id === id); if (!e) return "";
    const a = node(e.from), b = node(e.to);
    return `<div class="rel"><div class="lbl">${esc(a?.label)} → ${esc(b?.label)}<small>${esc(e.type)}</small></div><button class="ghost" data-unhide="${esc(id)}">↺ 복원</button></div>`; }).join("") || "";
  $("#sMeta").textContent = `데이터 생성: ${S.meta.built || "-"} · 문서 ${S.meta.documents || "-"} · 조문 ${S.meta.articles || "-"} · 자동관계 ${S.meta.edges || "-"} · 직접 추가 선 ${S.edits.edges.length} · 주제 노드 ${S.edits.nodes.length}`;
  $("#dlgSet").showModal();
}

/* ---------- 이동 (주소 # 사용: 뒤로가기 지원) ---------- */
function go(id) { const h = id ? "#" + encodeURIComponent(id) : "#"; if (location.hash !== h) location.hash = h; else route(); }
function route() {
  const id = decodeURIComponent(location.hash.slice(1)) || null;
  S.focus = id && node(id) ? id : null;
  redraw(); renderDetail(); renderList();
  if (S.focus && isMobile()) mshow("detail");
}
const isMobile = () => matchMedia("(max-width:900px)").matches;
function mshow(id) {
  ["side", "graphwrap", "detail"].forEach(x => $("#" + x).classList.toggle("mshow", x === id));
  document.querySelectorAll("#mtabs button").forEach(b => b.classList.toggle("on", b.dataset.m === id));
  if (id === "graphwrap" && S.cy) { S.cy.resize(); redraw(); }
}

/* ---------- 이벤트 ---------- */
function bind() {
  const q = $("#q"), R = $("#results");
  q.addEventListener("input", () => { const ids = search(q.value); R.innerHTML = ids.map(id => resRow(id)).join("") || (q.value.trim() ? `<div class="res">결과 없음</div>` : ""); R.style.display = q.value.trim() ? "block" : "none"; });
  q.addEventListener("keydown", ev => { if (ev.key === "Enter") { const f = R.querySelector("[data-id]"); if (f) { go(f.dataset.id); R.style.display = "none"; q.blur(); } } if (ev.key === "Escape") R.style.display = "none"; });
  R.addEventListener("click", ev => { const r = ev.target.closest("[data-id]"); if (r) { go(r.dataset.id); R.style.display = "none"; q.blur(); } });
  document.addEventListener("click", ev => { if (!ev.target.closest(".search")) R.style.display = "none"; });
  $("#list").addEventListener("click", ev => { const r = ev.target.closest("[data-id]"); if (r) go(r.dataset.id); });
  document.querySelectorAll(".tabs button").forEach(b => b.onclick = () => { TAB = b.dataset.tab; document.querySelectorAll(".tabs button").forEach(x => x.classList.toggle("on", x === b)); renderList(); });
  document.querySelectorAll("#mtabs button").forEach(b => b.onclick = () => mshow(b.dataset.m));
  // 상세·설정 안의 버튼들 (위임)
  document.body.addEventListener("click", ev => {
    const t = ev.target.closest("[data-go],[data-edit],[data-del],[data-hide],[data-unhide]"); if (!t) return;
    if (t.dataset.go) { go(t.dataset.go); return; }
    const find = id => S.edges.find(e => e.id === id);
    if (t.dataset.edit) { const e = find(t.dataset.edit); openEdge({ from: e.from, to: e.to, edit: e }); }
    if (t.dataset.del && confirm("이 선을 지울까요?")) op({ t: "delete", id: t.dataset.del });
    if (t.dataset.hide) op({ t: "hide", id: t.dataset.hide });
    if (t.dataset.unhide) { op({ t: "unhide", id: t.dataset.unhide }); if ($("#dlgSet").open) openSettings(); }
  });
  $("#btnHome").onclick = () => { go(null); if (isMobile()) mshow("graphwrap"); };
  $("#btnFit").onclick = fitCap;
  $("#depth").onchange = redraw;
  $("#btnAddEdge").onclick = () => S.focus ? openEdge({ from: S.focus }) : toast("먼저 출발할 조문·문서를 고르세요.");
  $("#btnAddNode").onclick = () => openNode();
  $("#btnTypes").onclick = () => {
    $("#typeChecks").innerHTML = Object.entries(ETYPES).map(([k, v]) => `<label style="display:flex;gap:8px;align-items:center;color:var(--text);font-size:14px">
      <input type="checkbox" data-ty="${k}" ${v.on ? "checked" : ""} style="width:auto"><i style="width:22px;height:4px;background:${v.hex};display:inline-block"></i>${k} <small class="help">${v.help}</small></label>`).join("");
    $("#dlgTypes").showModal();
  };
  $("#typeChecks").addEventListener("change", ev => { const k = ev.target.dataset.ty; ETYPES[k].on = ev.target.checked;
    localStorage.setItem(LS.types, JSON.stringify(Object.fromEntries(Object.entries(ETYPES).map(([a, b]) => [a, b.on]))));
    rebuild(); redraw(); renderDetail(); });
  // 선 창
  $("#eToQ").addEventListener("input", ev => { $("#eToPick").innerHTML = search(ev.target.value, 30).map(id => resRow(id)).join(""); });
  $("#eToPick").addEventListener("click", ev => { const r = ev.target.closest("[data-id]"); if (!r) return; ev.stopPropagation();
    EDGE.to = r.dataset.id; $("#eTo").hidden = false; $("#eTo").innerHTML = resRow(EDGE.to, "x"); $("#eToPick").innerHTML = ""; $("#eToQ").value = ""; });
  $("#eSwap").onclick = () => { if (!EDGE.to) { toast("도착을 먼저 고르세요."); return; } [EDGE.from, EDGE.to] = [EDGE.to, EDGE.from];
    $("#eFrom").innerHTML = resRow(EDGE.from, "x"); $("#eTo").innerHTML = resRow(EDGE.to, "x"); };
  $("#eType").onchange = ev => $("#eTypeOther").hidden = ev.target.value !== "__other";
  $("#eOk").onclick = edgeOk;
  // 저장·설정
  $("#btnSave").onclick = saveGitHub;
  $("#btnSet").onclick = openSettings;
  $("#sOk").onclick = () => { localStorage.setItem(LS.cfg, JSON.stringify({ repo: $("#sRepo").value.trim(), branch: $("#sBranch").value.trim() || "main", token: $("#sToken").value.trim() })); $("#dlgSet").close(); toast("설정을 이 기기에 저장했습니다."); };
  $("#sForget").onclick = () => { const c = cfg(); c.token = ""; localStorage.setItem(LS.cfg, JSON.stringify(c)); $("#sToken").value = ""; toast("이 기기에서 토큰을 지웠습니다."); };
  $("#sExport").onclick = () => { const blob = new Blob([JSON.stringify(S.edits, null, 1)], { type: "application/json" });
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "edits.json"; a.click(); URL.revokeObjectURL(a.href); };
  $("#sImport").onchange = async ev => { const f = ev.target.files[0]; if (!f) return;
    try { const j = normEdits(JSON.parse(await f.text()));
      S.draft = { ops: ["import"], nodes: j.nodes, edges: j.edges, hidden: j.hidden, unhidden: [], changed: j.changed, deleted: [] };
      S.edits = mergeEdits(S.remoteEdits, S.draft); localStorage.setItem(LS.draft, JSON.stringify(S.draft));
      rebuild(); route(); toast("가져왔습니다. 저장을 눌러야 GitHub에 올라갑니다."); } catch (e) { toast("JSON을 읽지 못했습니다."); } };
  $("#sDiscard").onclick = () => { if (!S.draft || !confirm("저장 안 한 수정을 모두 버릴까요?")) return;
    S.draft = null; localStorage.removeItem(LS.draft); S.edits = clone(S.remoteEdits); rebuild(); route(); $("#dlgSet").close(); };
  window.addEventListener("hashchange", route);
  window.addEventListener("beforeunload", ev => { /* 초안은 localStorage에 남아 있어 닫아도 안 사라짐 */ });
}

(async function main() {
  bind();
  try { await load(); } catch (e) { $("#status").textContent = "데이터를 못 읽음"; $("#detail").innerHTML = `<div class="empty">data 폴더를 읽지 못했습니다.<br>${esc(e.message)}<br><br>PC에서 파일을 바로 열면(file://) 막힙니다. README의 로컬 실행 방법을 보세요.</div>`; return; }
  buildIndex();
  if (typeof cytoscape === "undefined") { toast("관계망 그림 라이브러리를 못 불러왔습니다(인터넷 연결 확인)."); }
  else initCy();
  route();
  if (S.draft) toast(`저장 안 한 수정 ${S.draft.ops.length}건을 이어서 보여줍니다.`);
})();
