#!/usr/bin/env python3
"""Re-crawl the official book list of grades 10-12 (تجربی، ریاضی، انسانی) from chap.sch.ir into data/curriculum/books-1405.json.

The site is the Ministry of Education's textbook portal (اداره کل نظارت بر نشر و توزیع مواد آموزشی). It answers on plain http
(its https certificate has expired). Only metadata is written: titles, official codes, page and PDF URLs, page counts.
PDFs are downloaded to --cache (outside the repo) only to read page counts and the printed-page ranges in their outlines;
nothing from the book body is stored. The tables of contents in toc-1405.txt are transcribed by hand from each book's «فهرست»
(see docs/CURRICULUM-fa.md) and re-checked by tools/build-curriculum.mjs.

    python3 tools/curriculum/crawl_chap.py --cache /tmp/chap-cache            # needs: curl, pdfinfo (poppler); PyMuPDF optional
Then:  node tools/build-curriculum.mjs && node tools/build-sql.mjs
"""
import argparse, concurrent.futures as cf, datetime, html, json, os, re, subprocess, sys, urllib.parse

BASE = 'http://chap.sch.ir'
LISTINGS = {  # stream -> grade -> category path on chap.sch.ir
    'riazi': {10: '/category/دوره/دوره-آموزش-متوسطه/متوسطه-نظری/ریاضی-فیزیک/سال-دوم', 11: '/category/دوره/دوره-آموزش-متوسطه/متوسطه-نظری/ریاضی-فیزیک/سال-سوم', 12: '/category/دوره/711'},
    'tajrobi': {10: '/category/دوره/دوره-آموزش-متوسطه/متوسطه-نظری/علوم-تجربی/سال-دوم', 11: '/category/دوره/دوره-آموزش-متوسطه/متوسطه-نظری/علوم-تجربی/سال-سوم', 12: '/category/دوره/712'},
    'ensani': {10: '/category/دوره/دوره-آموزش-متوسطه/متوسطه-نظری/علوم-انسانی/سال-دوم', 11: '/category/دوره/دوره-آموزش-متوسطه/متوسطه-نظری/علوم-انسانی/سال-سوم', 12: '/category/دوره/709'},
}
SIDEBAR_NOISE = {'13077', '13078', '9000', '6915'}  # teacher-guide links repeated on every page
SUBJECTS = [('انسان و محیط', 'environment'), ('زیست', 'biology'), ('شیمی', 'chemistry'), ('فیزیک', 'physics'), ('ریاضیات گسسته', 'discrete'), ('ریاضی و آمار', 'math_stats'),
            ('ریاضی', 'math'), ('هندسه', 'geometry'), ('حسابان', 'calculus'), ('آمار و احتمال', 'statistics'), ('زمین شناسی', 'geology'), ('علوم و فنون ادبی', 'literary_arts'),
            ('فارسی', 'persian_lit'), ('نگارش', 'writing'), ('عربی', 'arabic'), ('ضمیمه دین', 'religion_sunni'), ('دین و زندگی', 'religion'), ('تعلیمات ادیان', 'religion_minorities'),
            ('کتاب کار انگلیسی', 'english_workbook'), ('انگلیسی', 'english'), ('جامعه شناسی', 'sociology'), ('تاریخ معاصر', 'contemporary_history'), ('تاریخ', 'history'),
            ('جغرافیا', 'geography'), ('منطق', 'logic'), ('فلسفه', 'philosophy'), ('روان شناسی', 'psychology'), ('اقتصاد', 'economics'), ('آزمایشگاه', 'lab'), ('آمادگی دفاعی', 'defense'),
            ('هنر', 'art'), ('کارگاه کارآفرینی', 'entrepreneurship'), ('تفکر و سواد', 'media_literacy'), ('سلامت', 'health'), ('مدیریت خانواده', 'family'), ('هویت اجتماعی', 'social_identity'),
            ('تحلیل فرهنگی', 'cultural_analysis')]
CORE = {'biology', 'chemistry', 'physics', 'math', 'geometry', 'calculus', 'statistics', 'discrete', 'geology', 'math_stats', 'literary_arts', 'sociology', 'history', 'geography',
        'logic', 'philosophy', 'psychology', 'economics', 'persian_lit', 'arabic', 'religion', 'english'}
COMPANION = {'english_workbook', 'lab', 'religion_sunni', 'religion_minorities'}
GENERAL_KONKUR = {'persian_lit', 'arabic', 'religion', 'english'}


def get(url):
    return subprocess.run(['curl', '-sS', '-m', '60', url], capture_output=True, text=True).stdout


def book_ids(path):
    ids, page = [], 0
    while page < 5:
        h = get(BASE + urllib.parse.quote(path) + (f'?page={page}' if page else ''))
        new = [(i, html.unescape(t).strip()) for i, t in re.findall(r'href="(?:http://chap\.sch\.ir)?/books/(\d+)"[^>]*>([^<]{2,120})<', h) if i not in SIDEBAR_NOISE]
        new = [x for x in new if x not in ids]
        if not new: break
        ids += new; page += 1
    return ids


def book_meta(bid):
    h = get(f'{BASE}/books/{bid}')
    code = re.search(r'کد کتاب:.{0,200}?(\d{6})', h, re.S)
    year = re.search(r'سال تحصیلی:.{0,200}?(\d{4}-\d{4})', h, re.S)
    posted = re.search(r'تاریخ ارسال.{0,80}?(\d{4}/\d\d/\d\d)', h, re.S)
    pdfs = re.findall(r'href="(http://chap\.sch\.ir/sites/default/files/lbooks/[^"]+\.pdf)"', h)
    return {'code': code and code.group(1), 'year': year and year.group(1), 'posted': posted and posted.group(1), 'pdf': pdfs[0] if pdfs else None}


def pdf_facts(pdf_url, cache):
    f = os.path.join(cache, os.path.basename(pdf_url))
    if not os.path.exists(f):
        subprocess.run(['curl', '-sS', '-m', '600', '-C', '-', '-o', f + '.part', pdf_url], check=True); os.replace(f + '.part', f)
    pages = int(re.search(r'Pages:\s+(\d+)', subprocess.run(['pdfinfo', f], capture_output=True, text=True).stdout).group(1))
    last = None
    try:
        import fitz  # the printed-page ranges InDesign leaves in the outline ("069-126-C110204")
        for x in fitz.open(f).get_toc():
            for a, b in re.findall(r'(\d{1,3})\s*-\s*(\d{1,3})', x[1]): last = max(last or 0, int(b))
    except ImportError:
        pass
    return pages, last


def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--cache', required=True); ap.add_argument('--out', default=os.path.join(os.path.dirname(__file__), '../../data/curriculum/books-1405.json'))
    a = ap.parse_args(); os.makedirs(a.cache, exist_ok=True)
    found = {}
    for stream, grades in LISTINGS.items():
        for grade, path in grades.items():
            for bid, title in book_ids(path):
                found.setdefault(bid, {'title': title, 'streams': set()})['streams'].add(stream)
    with cf.ThreadPoolExecutor(6) as ex:
        metas = dict(zip(found, ex.map(book_meta, list(found))))
    toc = open(os.path.join(os.path.dirname(a.out), 'toc-1405.txt'), encoding='utf8').read()
    mapped = set(re.findall(r'^@ (\d{6})', toc, re.M))
    books = []
    for bid, v in found.items():
        m = metas[bid]
        if not m['code'] or not m['code'].startswith(('110', '111', '112')) or not m['pdf']: continue
        subj = next((k for w, k in SUBJECTS if w in v['title']), None)
        if subj is None: print('unknown subject:', v['title'], file=sys.stderr); continue
        pages, last = pdf_facts(m['pdf'], a.cache)
        books.append({'code': m['code'], 'title': v['title'], 'grade': {'110': 10, '111': 11, '112': 12}[m['code'][:3]], 'subject': subj,
                      'kind': 'core' if subj in CORE else 'companion' if subj in COMPANION else 'general', 'konkur_general': subj in GENERAL_KONKUR,
                      'streams': sorted(v['streams']), 'academic_year': m['year'], 'posted': m['posted'], 'page_url': f'{BASE}/books/{bid}', 'pdf_url': m['pdf'],
                      'pdf_pages': pages, 'last_printed_page': last, 'toc_status': 'mapped' if m['code'] in mapped else 'pending'})
    books.sort(key=lambda b: b['code'])
    old = json.load(open(a.out, encoding='utf8')) if os.path.exists(a.out) else {'source': {}}
    src = {**old.get('source', {}), 'crawled': datetime.date.today().isoformat(), 'listing_pages': {f'{s}-{g}': BASE + urllib.parse.quote(p) for s, gs in LISTINGS.items() for g, p in gs.items()}}
    json.dump({'source': src, 'books': books}, open(a.out, 'w', encoding='utf8'), ensure_ascii=False, indent=1)
    print(f'{len(books)} books -> {a.out}')


if __name__ == '__main__':
    main()
