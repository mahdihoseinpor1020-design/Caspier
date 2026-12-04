#!/usr/bin/env python3
"""Caspier REST backup (fallback when no Postgres connection string is available): export / import tables through
Supabase's PostgREST API with the service key. Standard library only.

  export --out DIR --tables "casper_* learn_* users"   → DIR/<table>.jsonl + DIR/manifest.json
  import --dir DIR                                      → upserts every table, parents before children (foreign keys)

Environment: SUPABASE_URL, SUPABASE_SECRET_KEY. Nothing is printed except table names and row counts.
"""
import argparse, fnmatch, json, os, re, sys, urllib.error, urllib.parse, urllib.request

PAGE = 1000
CHUNK = 500


def _req(method, path, body=None, headers=None, timeout=60):
    base = os.environ["SUPABASE_URL"].rstrip("/")
    key = os.environ["SUPABASE_SECRET_KEY"]
    h = {"apikey": key, "Accept": "application/json"}
    if key.startswith("eyJ"):
        h["Authorization"] = "Bearer " + key
    if body is not None:
        h["Content-Type"] = "application/json"
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(base + "/rest/v1/" + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as res:
            txt = res.read().decode("utf-8")
            return json.loads(txt) if txt else None
    except urllib.error.HTTPError as e:
        raise SystemExit(f"rest_backup: HTTP {e.code} on {method} {path.split('?')[0]}")


def schema():
    """tables → {columns, pk, fks} from PostgREST's OpenAPI description."""
    spec = _req("GET", "")
    out = {}
    for name, d in (spec.get("definitions") or {}).items():
        props = d.get("properties") or {}
        pk = [c for c, p in props.items() if "<pk/>" in (p.get("description") or "")]
        fks = sorted({m.group(1) for p in props.values() for m in [re.search(r"<fk table='([^']+)'", p.get("description") or "")] if m})
        out[name] = {"columns": list(props), "pk": pk, "fks": fks}
    return out


def order_tables(names, sch):
    """parents first (tables referenced by a foreign key come before the tables that reference them)."""
    names = list(names)
    done, out = set(), []

    def visit(t, stack=()):
        if t in done or t in stack:
            return
        for p in sch.get(t, {}).get("fks", []):
            if p in names and p != t:
                visit(p, stack + (t,))
        done.add(t)
        out.append(t)

    for t in sorted(names):
        visit(t)
    return out


def export(out, patterns):
    sch = schema()
    pats = patterns.split()
    names = [t for t in sch if any(fnmatch.fnmatchcase(t, p) for p in pats)]
    os.makedirs(out, exist_ok=True)
    manifest = {"version": 1, "tables": []}
    for t in order_tables(names, sch):
        pk = sch[t]["pk"]
        order = "&order=" + ",".join(urllib.parse.quote(c) + ".asc" for c in pk) if pk else ""
        n = 0
        with open(os.path.join(out, t + ".jsonl"), "w", encoding="utf-8") as f:
            off = 0
            while True:
                rows = _req("GET", f"{urllib.parse.quote(t)}?select=*{order}&limit={PAGE}&offset={off}") or []
                for r in rows:
                    f.write(json.dumps(r, ensure_ascii=False) + "\n")
                n += len(rows)
                if len(rows) < PAGE:
                    break
                off += PAGE
        manifest["tables"].append({"name": t, "rows": n, "pk": pk, "fks": sch[t]["fks"]})
        print(f"exported {t}: {n}")
    with open(os.path.join(out, "manifest.json"), "w", encoding="utf-8") as f:
        json.dump(manifest, f, ensure_ascii=False, indent=1)


def import_(d):
    with open(os.path.join(d, "manifest.json"), encoding="utf-8") as f:
        manifest = json.load(f)
    for t in manifest["tables"]:
        name, pk = t["name"], t["pk"]
        rows = []
        with open(os.path.join(d, name + ".jsonl"), encoding="utf-8") as f:
            rows = [json.loads(line) for line in f if line.strip()]
        q = "?on_conflict=" + ",".join(pk) if pk else ""
        for i in range(0, len(rows), CHUNK):
            _req("POST", urllib.parse.quote(name) + q, rows[i:i + CHUNK], {"Prefer": "resolution=merge-duplicates,return=minimal"})
        print(f"imported {name}: {len(rows)}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    e = sub.add_parser("export"); e.add_argument("--out", required=True); e.add_argument("--tables", required=True)
    i = sub.add_parser("import"); i.add_argument("--dir", required=True)
    a = ap.parse_args()
    if not os.environ.get("SUPABASE_URL") or not os.environ.get("SUPABASE_SECRET_KEY"):
        sys.exit("rest_backup: SUPABASE_URL and SUPABASE_SECRET_KEY are required")
    export(a.out, a.tables) if a.cmd == "export" else import_(a.dir)
