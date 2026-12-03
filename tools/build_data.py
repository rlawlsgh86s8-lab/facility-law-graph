# -*- coding: utf-8 -*-
"""공식자료 PDF → 관계망 데이터(JSON) 만들기.

사용법 (PowerShell):
    python tools/build_data.py "<공식자료 폴더>" "<의무목록.csv>"

- 공식자료 폴더는 읽기만 한다 (쓰기·수정 없음).
- 결과: data/documents.json, data/articles.json, data/edges_auto.json,
        data/obligations.json, data/text/*.json
- data/edits.json(사람이 고친 관계)은 건드리지 않는다. 없을 때만 빈 파일을 만든다.
"""
import csv, json, os, re, sys, datetime
import pymupdf

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, "data")
TODAY = datetime.date.today().strftime("%Y%m%d")

# 조문을 뽑지 않을 묶음책·대용량 기술기준 (문서 노드만 만든다)
NO_ARTICLES = ["최신 소방관계법령", "NFTC", "한국전기설비규정", "agency_cost", "사업대가",
               "safety_", "사업수행능력"]

FIELD = {"01": "전기", "02": "소방", "03": "건축", "04": "기계설비", "05": "승강기",
         "06": "정보통신", "07": "고압가스", "08": "화학물질"}

LEVEL_ORDER = {"법": 0, "령": 1, "규칙": 2, "고시": 3, "참고": 4}


def parse_name(fname):
    """파일명 → (법령군, 단계, 종류, 번호, 시행일)"""
    base = fname[:-4] if fname.lower().endswith(".pdf") else fname
    m = re.match(r"^(.*?)\(([^()]*)\)\((제?[^()]*호)\)\((\d{8})\)$", base)
    if not m:
        if "한국전기설비규정" in base:
            return "한국전기설비규정", "고시", "고시", "제2025-227호", ""
        return base, "참고", "참고자료", "", ""
    title, kind, no, date = m.groups()
    title = title.strip()
    if "법률" in kind:
        level = "법"
    elif "대통령령" in kind:
        level = "령"
    elif kind.endswith("부령"):
        level = "규칙"
    else:
        level = "고시"
    fam = title
    for suf in (" 시행령", " 시행규칙"):
        if fam.endswith(suf):
            fam = fam[: -len(suf)]
    if level == "령" and not title.endswith("시행령"):
        level = "령"  # 독립 대통령령(규정)
    return fam, level, kind, no, date


PAGE_NOISE = re.compile(r"법제처\s*\d+\s*국가법령정보센터\s*\n[^\n]*\n")
HEAD = re.compile(r"^제(\d+)조(?:의(\d+))?(?:\s*\(([^)\n]{1,80})\)|\s+삭제)", re.M)
BYEOLPYO = re.compile(r"\[별표\s*(\d+(?:의\d+)?)\]\s*(?:<[^>]*>\s*)?([^\[\n■]{2,120}?)(?:\(|\n|$)")
BYEOLJI = re.compile(r"\[별지\s*제?(\d+(?:의\d+)?)호\s*서식\]\s*(?:<[^>]*>\s*)?([^\[\n■]{2,80})")


def art_no(n, sub):
    return f"{int(n)}" + (f"의{int(sub)}" if sub else "")


def art_sort(no):
    m = re.match(r"(별표|별지)?(\d+)(?:의(\d+))?", no)
    pre = {None: 0, "별표": 1, "별지": 2}[m.group(1)]
    return (pre, int(m.group(2)), int(m.group(3) or 0))


def extract(path):
    d = pymupdf.open(path)
    pages = [pg.get_text() for pg in d]
    return pages


def split_articles(pages):
    """본문(부칙 전까지)에서 조문 머리를 찾아 조문별 본문·쪽수를 돌려준다."""
    # 쪽 경계 위치 기록
    full, starts = "", []
    for t in pages:
        starts.append(len(full))
        full += PAGE_NOISE.sub("\n", t) + "\n"

    def page_of(pos):
        lo = 0
        for i, s in enumerate(starts):
            if s <= pos:
                lo = i
        return lo + 1

    m_end = re.search(r"^\s*부\s*칙\s*(<|\n|$)", full, re.M)
    body_end = m_end.start() if m_end else len(full)
    heads, last = [], (0, 0)
    for m in HEAD.finditer(full, 0, body_end):
        n, sub = int(m.group(1)), int(m.group(2) or 0)
        if (n, sub) < last:  # 번호가 거꾸로 가면 본문 속 인용으로 보고 버림
            continue
        if (n, sub) == last and heads:
            continue
        last = (n, sub)
        heads.append(m)
    arts = []
    for i, m in enumerate(heads):
        end = heads[i + 1].start() if i + 1 < len(heads) else body_end
        title = (m.group(3) or "").strip()
        text = full[m.start():end].strip()
        arts.append({
            "no": art_no(m.group(1), m.group(2)),
            "title": title if title else "삭제",
            "deleted": title == "" or bool(re.match(r"^제\d+조(의\d+)?\s+삭제", text)),
            "page": page_of(m.start()),
            "text": re.sub(r"[ \t]+", " ", text),
        })
    # 별표·별지 (책 뒤쪽 ■ 머리 쪽을 우선)
    extra = {}
    for kind, rx in (("별표", BYEOLPYO), ("별지", BYEOLJI)):
        for m in rx.finditer(full):
            key = f"{kind}{m.group(1)}"
            title = re.sub(r"\s+", " ", m.group(2)).strip(" .")
            pos = m.start()
            is_head = full.rfind("■", max(0, pos - 80), pos) != -1
            e = extra.setdefault(key, {"no": key, "title": "", "page": page_of(pos),
                                       "head": False, "deleted": False, "text": ""})
            if not is_head and len(title) > len(e["title"]) and not e.get("listed"):
                e["title"], e["listed"] = title[:80], True
            if not e["title"]:
                e["title"] = title[:80]
            if is_head and not e["head"]:
                e["page"], e["head"] = page_of(pos), True
    for e in extra.values():
        if e["head"]:  # 별표 본문: 그 쪽 글자 일부
            e["text"] = re.sub(r"\s+", " ", PAGE_NOISE.sub(" ", pages[e["page"] - 1]))[:3000]
        e.pop("head"); e.pop("listed", None)
        arts.append(e)
    return arts


def main(src, ob_csv):
    docs, arts, texts = {}, {}, {}
    files = []
    for dp, _, fs in os.walk(src):
        for f in fs:
            files.append(os.path.join(dp, f))
    files.sort()
    stems = {os.path.splitext(p)[0] for p in files if p.lower().endswith(".pdf")}
    alt = {}
    for p in files:
        st, ext = os.path.splitext(p)
        if ext.lower() != ".pdf" and st in stems:
            alt.setdefault(st, []).append(ext[1:].lower())
    files = [p for p in files if p.lower().endswith(".pdf") or os.path.splitext(p)[0] not in stems]
    for p in files:
        rel = os.path.relpath(p, src).replace("\\", "/")
        fname = os.path.basename(p)
        field = FIELD.get(rel[:2], "기타")
        is_pdf = fname.lower().endswith(".pdf")
        fam, level, kind, no, date = parse_name(fname) if is_pdf else parse_name(fname.rsplit(".", 1)[0] + ".pdf")
        if not is_pdf:
            level, kind = "참고", "PDF 아님(" + fname.rsplit(".", 1)[-1] + ")"
            fam = fname.rsplit(".", 1)[0]
        did = f"D:{fam}|{level}"
        ver = {"file": rel, "date": date, "no": no, "kind": kind, "pages": 0,
               "also": alt.get(os.path.splitext(p)[0], [])}
        if level == "참고":
            fam = fname.rsplit(".", 1)[0]
            did = f"D:{fam}|{level}"
        doc = docs.setdefault(did, {"id": did, "family": fam, "level": level, "field": field,
                                    "title": fam if level == "참고" else (re.sub(r"\(.*$", "", fname.rsplit(".", 1)[0]).strip() or fam),
                                    "versions": []})
        doc["versions"].append(ver)
        if not is_pdf:
            continue
        pages = extract(p)
        ver["pages"] = len(pages)
        if any(k in fname for k in NO_ARTICLES):
            ver["articles"] = False
            continue
        ver["articles"] = True
        ver["_arts"] = split_articles(pages)

    # 시행 중인 판 고르기: 오늘 이전 가장 최근, 없으면 가장 이른 판
    for d in docs.values():
        vs = sorted(d["versions"], key=lambda v: v["date"])
        cur = [v for v in vs if v["date"] and v["date"] <= TODAY]
        pick = cur[-1] if cur else vs[0]
        for v in vs:
            v["current"] = v is pick
        d["versions"] = vs
        # 문서 노드 기준 조문: 현행판 (없으면 조문 있는 판)
        src_v = pick if pick.get("_arts") else next((v for v in vs if v.get("_arts")), None)
        if not src_v:
            continue
        tkey = "t%03d" % (len(texts) + 1)
        d["text"] = tkey
        texts[tkey] = {}
        for a in src_v["_arts"]:
            aid = f"L:{d['family']}|{d['level']}|{a['no']}"
            other = [v["date"] for v in vs if v is not src_v and v.get("_arts")
                     and any(x["no"] == a["no"] for x in v["_arts"])]
            arts[aid] = {"id": aid, "doc": d["id"], "no": a["no"], "title": a["title"],
                         "page": a["page"], "deleted": a["deleted"], "other_versions": other}
            texts[tkey][a["no"]] = a["text"][:20000]
        # 다른 판에만 있는 조문(예: 개정판 신설 조문)
        for v in vs:
            if v is src_v or not v.get("_arts"):
                continue
            for a in v["_arts"]:
                aid = f"L:{d['family']}|{d['level']}|{a['no']}"
                if aid not in arts:
                    arts[aid] = {"id": aid, "doc": d["id"], "no": a["no"], "title": a["title"],
                                 "page": a["page"], "deleted": a["deleted"], "other_versions": [],
                                 "only_in": v["date"]}
                    texts[tkey][a["no"]] = a["text"][:20000]

    # ---- 자동 관계 ----
    fam_level = {}
    for d in docs.values():
        fam_level[d["family"] + {"법": "", "령": " 시행령", "규칙": " 시행규칙"}.get(d["level"], "")] = (d["family"], d["level"])
        fam_level.setdefault(d["family"], (d["family"], d["level"]))
    edges = {}

    def add(t, a, b, why):
        if a == b or a not in arts and not a.startswith(("D:", "O:")) or b not in arts and not b.startswith("D:"):
            return
        k = f"a:{t}:{a}>{b}"
        e = edges.setdefault(k, {"id": k, "type": t, "from": a, "to": b, "count": 0, "why": why})
        e["count"] += 1

    REF = re.compile(r"(「([^」]{2,60})」\s*|(?<![가-힣])(법|영)\s*)?제(\d+)조(?:의(\d+))?")
    BP = re.compile(r"(?:(법|영)\s*)?별표\s*(\d+(?:의\d+)?)")
    for aid, a in arts.items():
        d = docs[a["doc"]]
        fam, lvl = d["family"], d["level"]
        body = texts[d["text"]].get(a["no"], "")
        if a["no"].startswith("별"):
            continue
        body = re.sub(r"^제\d+조(의\d+)?\s*(\([^)]*\))?", "", body)  # 머리 제외
        for m in REF.finditer(body):
            no = art_no(m.group(4), m.group(5))
            if m.group(2):  # 「다른 법령」 제n조
                fl = fam_level.get(m.group(2).strip())
                if fl:
                    add("인용", aid, f"L:{fl[0]}|{fl[1]}|{no}", m.group(0))
            elif m.group(3) == "법":
                add("위임근거", aid, f"L:{fam}|법|{no}", m.group(0))
            elif m.group(3) == "영":
                add("위임근거", aid, f"L:{fam}|령|{no}", m.group(0))
            else:
                add("내부참조", aid, f"L:{fam}|{lvl}|{no}", m.group(0))
        for m in BP.finditer(body):
            tl = {"법": "법", "영": "령"}.get(m.group(1), lvl)
            add("별표", aid, f"L:{fam}|{tl}|별표{m.group(2)}", m.group(0))
        for m in re.finditer(r"별지\s*제(\d+(?:의\d+)?)호\s*서식", body):
            add("서식", aid, f"L:{fam}|{lvl}|별지{m.group(1)}", m.group(0))
    # 하위법령 → 법 (문서 단위)
    for d in docs.values():
        if d["level"] in ("령", "규칙"):
            up = f"D:{d['family']}|{'법' if d['level'] == '령' else '령'}"
            if up in docs:
                k = f"a:하위법령:{d['id']}>{up}"
                edges[k] = {"id": k, "type": "하위법령", "from": d["id"], "to": up, "count": 1, "why": ""}

    # ---- 의무목록 (회사 정보 칸 제외) ----
    ALIAS = {"전기안전관리법": "전기안전관리법", "화재예방법": "화재의 예방 및 안전관리에 관한 법률",
             "소방시설법": "소방시설 설치 및 관리에 관한 법률", "소방시설공사업법": "소방시설공사업법",
             "기계설비법": "기계설비법", "승강기 안전관리법": "승강기 안전관리법",
             "정보통신공사업법": "정보통신공사업법", "건축법": "건축법",
             "고압가스안전관리법": "고압가스 안전관리법", "고압가스법": "고압가스 안전관리법",
             "화학물질관리법": "화학물질관리법", "화관법": "화학물질관리법"}
    DEFAULT = {"전기": "전기안전관리법"}
    SUBMIT = [(r"동탄구청|화성시청|구청|시청", "시장·군수·구청장")]
    obs = []
    tok = re.compile("|".join(sorted(map(re.escape, ALIAS), key=len, reverse=True))
                     + r"|시행령|시행규칙|제\d+조(?:의\d+)?|별표\s*\d+(?:의\d+)?")
    if ob_csv and os.path.exists(ob_csv):
        for r in csv.DictReader(open(ob_csv, encoding="utf-8-sig")):
            oid = "O:" + r["의무ID"]
            sub = r["제출처"]
            for rx, rep in SUBMIT:
                sub = re.sub(rx, rep, sub)
            obs.append({"id": oid, "code": r["의무ID"], "field": r["분야"], "title": r["의무"],
                        "trigger": r["트리거"], "deadline": r["기한규칙"], "submit": sub,
                        "form": r["서식"], "basis": r["근거조항"]})
            fam, lvl = DEFAULT.get(r["분야"]), "법"
            named, linked = [], set()
            for m in tok.finditer(r["근거조항"]):
                t = m.group(0)
                if t in ALIAS:
                    fam, lvl = ALIAS[t], "법"
                    named.append(fam)
                elif t == "시행령":
                    lvl = "령"
                elif t == "시행규칙":
                    lvl = "규칙"
                elif fam:
                    no = re.sub(r"\s+", "", t.replace("제", "").replace("조", ""))
                    add("의무근거", oid, f"L:{fam}|{lvl}|{no}", t)
                    linked.add(fam)
            for f in named:
                if f not in linked and f"D:{f}|법" in docs:
                    add("의무근거", oid, f"D:{f}|법", f)

    # ---- 저장 ----
    for d in docs.values():
        for v in d["versions"]:
            v.pop("_arts", None)
    os.makedirs(os.path.join(DATA, "text"), exist_ok=True)
    dl = sorted(docs.values(), key=lambda d: (d["field"], d["family"], LEVEL_ORDER[d["level"]]))
    al = sorted(arts.values(), key=lambda a: (a["doc"], art_sort(a["no"])))

    def dump(name, obj):
        with open(os.path.join(DATA, name), "w", encoding="utf-8") as f:
            json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))

    dump("documents.json", dl)
    dump("articles.json", al)
    dump("edges_auto.json", sorted(edges.values(), key=lambda e: e["id"]))
    dump("obligations.json", obs)
    for k, v in texts.items():
        dump(f"text/{k}.json", v)
    meta = {"built": datetime.datetime.now().strftime("%Y-%m-%d %H:%M"), "documents": len(dl),
            "articles": len(al), "edges": len(edges), "obligations": len(obs)}
    dump("meta.json", meta)
    ep = os.path.join(DATA, "edits.json")
    if not os.path.exists(ep):
        with open(ep, "w", encoding="utf-8") as f:
            json.dump({"nodes": [], "edges": [], "hidden": [], "changed": {}}, f, ensure_ascii=False, indent=1)
    from collections import Counter
    print(meta)
    print(Counter(e["type"] for e in edges.values()))
    print(Counter(a["doc"] for a in al).most_common(5))


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2] if len(sys.argv) > 2 else None)
