#!/usr/bin/env python3
"""Textbook passages for grounded answers — ONLY from the official PDFs on chap.sch.ir and ONLY with the publisher's permission.

Every official textbook says (its copyright page): «کلیه حقوق مادی و معنوی این کتاب متعلق به سازمان پژوهش و برنامه‌ریزی آموزشی
… هرگونه استفاده از کتاب و اجزای آن به صورت چاپی و الکترونیکی و ارائه در پایگاه‌های مجازی، … تلخیص، … بدون کسب مجوز از این
سازمان ممنوع است». So this tool refuses to write anything unless --license names the written permission you hold
(e.g. "مجوز شمارهٔ … مورخ … سازمان پژوهش و برنامه‌ریزی آموزشی"). Without it, it only measures (--dry-run, the default):
how many passages and how many bytes the chosen books would take in Supabase (free plan: 500 MB for the whole database).

    python3 tools/curriculum/ingest_passages.py --cache /tmp/chap-cache --book 110216            # measure one book
    python3 tools/curriculum/ingest_passages.py --cache /tmp/chap-cache --all-mapped              # measure every mapped book
    python3 tools/curriculum/ingest_passages.py --cache /tmp/chap-cache --book 110216 \
        --license "مجوز … سازمان پژوهش و برنامه‌ریزی آموزشی" --out /tmp/passages-110216.sql     # write SQL to paste in Supabase

The SQL inserts into public.cur_passages (one row per printed page of a mapped lesson, ≤ 1 800 characters, normalised for
Postgres full-text search by public.cur_norm) and is idempotent (on conflict do nothing). Needs: curl, pdftotext (poppler).
"""
import argparse, json, os, re, subprocess, sys, unicodedata

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '../../data/curriculum')
MAX_CHARS = 1800


def clean(s):
    s = unicodedata.normalize('NFKC', s)
    s = re.sub('[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\ufffd]', '', s)
    s = s.replace('ي', 'ی').replace('ك', 'ک')
    return re.sub(r'[ \t]+', ' ', re.sub(r'\n{2,}', '\n', s)).strip()


def parse_toc(text):
    books, book, chap = {}, None, None
    for line in text.split('\n'):
        line = line.rstrip()
        if not line or line.lstrip().startswith('#'): continue
        m = re.match(r'^@ (\d{6})$', line)
        if m: book = books.setdefault(m.group(1), {'chapters': [], 'end': None}); continue
        m = re.match(r'^([CL]) (\d{1,2}) \| (.+?) \| (\d{1,3})$', line)
        if m:
            e = {'n': int(m.group(2)), 'title': m.group(3), 'page': int(m.group(4)), 'lessons': []}
            if m.group(1) == 'C': chap = e; book['chapters'].append(e)
            else: chap['lessons'].append(e)
            continue
        m = re.match(r'^E (\d{1,3})$', line)
        if m: book['end'] = int(m.group(1))
    return books


def lesson_pages(code, b, last):
    out = []
    for i, c in enumerate(b['chapters']):
        cend = b['chapters'][i + 1]['page'] - 1 if i + 1 < len(b['chapters']) else (b['end'] or last)
        ls = c['lessons'] or [{'n': 1, 'page': c['page']}]
        for k, l in enumerate(ls):
            lend = ls[k + 1]['page'] - 1 if k + 1 < len(ls) else cend
            if lend: out.append((f'k{code}-{c["n"]}-{l["n"]}', l['page'], lend))
    return out


def printed_offset(pages):
    """pdf index - printed number, by majority vote of page footers (a lone number on the last lines of a page)"""
    votes = {}
    for i, p in enumerate(pages):
        ls = [x.strip() for x in p.strip().split('\n') if x.strip()]
        for x in ls[-3:] + ls[:3]:
            m = re.fullmatch(r'([0-9۰-۹٠-٩]{1,3})', x) or re.match(r'^([0-9۰-۹٠-٩]{1,3})\s{2,}\S', x) or re.search(r'\S\s{2,}([0-9۰-۹٠-٩]{1,3})$', x)
            if m:
                n = int(m.group(1).translate(str.maketrans('۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩', '01234567890123456789')))
                votes[i - n] = votes.get(i - n, 0) + 1
    return max(votes, key=votes.get) if votes else None


def chunks(text):
    if len(text) <= MAX_CHARS: return [text]
    parts, cur = [], ''
    for sent in re.split(r'(?<=[.!؟?])\s+', text):
        if len(cur) + len(sent) + 1 > MAX_CHARS and cur: parts.append(cur); cur = ''
        cur = (cur + ' ' + sent).strip()[:MAX_CHARS]
    if cur: parts.append(cur)
    return parts


def sq(s): return "'" + s.replace("'", "''") + "'"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cache', required=True); ap.add_argument('--book', action='append', default=[]); ap.add_argument('--all-mapped', action='store_true')
    ap.add_argument('--license', default=''); ap.add_argument('--out'); ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    write = bool(a.license.strip()) and not a.dry_run
    if write and (len(a.license.strip()) < 10 or not a.out): sys.exit('--license must name the written permission, and --out the SQL file to write')
    books = {b['code']: b for b in json.load(open(os.path.join(DATA, 'books-1405.json'), encoding='utf8'))['books']}
    toc = parse_toc(open(os.path.join(DATA, 'toc-1405.txt'), encoding='utf8').read())
    codes = sorted(toc) if a.all_mapped else a.book
    if not codes: sys.exit('choose --book CODE (repeatable) or --all-mapped')
    os.makedirs(a.cache, exist_ok=True)
    rows, total_chars = [], 0
    for code in codes:
        b = books.get(code)
        if not b or code not in toc: sys.exit(f'{code}: not a mapped book')
        url = b['pdf_url']
        if not re.match(r'^http://chap\.sch\.ir/sites/default/files/lbooks/', url): sys.exit(f'{code}: refusing a non-official source {url}')
        f = os.path.join(a.cache, os.path.basename(url))
        if not os.path.exists(f):
            subprocess.run(['curl', '-sS', '-m', '600', '-C', '-', '-o', f + '.part', url], check=True); os.replace(f + '.part', f)
        pages = subprocess.run(['pdftotext', '-layout', f, '-'], capture_output=True, text=True).stdout.split('\f')
        off = printed_offset(pages)
        if off is None: print(f'{code}: printed page numbers not found, skipped', file=sys.stderr); continue
        n0 = len(rows)
        for key, p0, p1 in lesson_pages(code, toc[code], b.get('last_printed_page')):
            for p in range(p0, p1 + 1):
                i = p + off
                if not (0 <= i < len(pages)): continue
                body = clean(pages[i])
                if len(body) < 40: continue
                for ch in chunks(body):
                    if len(ch) >= 20: rows.append((key, p, ch, b['page_url'])); total_chars += len(ch)
        print(f'{code} {b["title"]}: offset {off}, {len(rows) - n0} passages', file=sys.stderr)
    est = int(total_chars * 2 * 2.6)  # UTF-8 Persian ≈ 2 bytes/char; body + normalised copy + tsvector + GIN index ≈ ×2.6
    print(json.dumps({'books': len(codes), 'passages': len(rows), 'chars': total_chars, 'estimated_bytes_in_postgres': est,
                      'estimated_mb': round(est / 1048576, 1), 'free_plan_mb': 500}, ensure_ascii=False))
    if not write:
        print('dry run: nothing written (pass --license with your written permission and --out to write SQL)', file=sys.stderr); return
    with open(a.out, 'w', encoding='utf8') as o:
        o.write('-- cur_passages from the official textbooks (chap.sch.ir) under: ' + a.license.replace('\n', ' ') + '\n')
        for key, p, body, src in rows:
            o.write(f"insert into public.cur_passages (lesson_key, page, body, norm, source_url, license) values ({sq(key)}, {p}, {sq(body)}, public.cur_norm({sq(body)}), {sq(src)}, {sq(a.license[:300])}) on conflict do nothing;\n")
    print(f'wrote {a.out}', file=sys.stderr)


if __name__ == '__main__':
    main()
