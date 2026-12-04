#!/usr/bin/env python3
"""Tiny in-memory PostgREST stand-in for the backup self-test (never used against a real database).
  python3 fake_postgrest.py PORT SEED.json   — SEED = {"tables": {name: {"pk": [...], "fks": [...], "rows": [...]}}}
GET /rest/v1/ → OpenAPI-like definitions · GET /rest/v1/<t>?select=*&order=&limit=&offset= · POST /rest/v1/<t>?on_conflict=pk (upsert)
GET /__dump → the whole state (for comparisons)."""
import json, sys, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT, SEED = int(sys.argv[1]), sys.argv[2]
with open(SEED, encoding="utf-8") as f:
    DB = json.load(f)["tables"]
KEY = "sb_secret_selftest"


class H(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _send(self, code, obj=None):
        body = b"" if obj is None else json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _auth(self):
        if self.headers.get("apikey") != KEY:
            self._send(401, {"message": "no"})
            return False
        return True

    def do_GET(self):
        if self.path == "/__dump":
            return self._send(200, DB)
        if not self._auth():
            return
        u = urllib.parse.urlparse(self.path)
        t = u.path[len("/rest/v1/"):]
        if t == "":
            defs = {}
            for name, d in DB.items():
                cols = sorted({k for r in d["rows"] for k in r} | set(d["pk"]))
                props = {c: {"description": "Note:\nThis is a Primary Key.<pk/>" if c in d["pk"] else ""} for c in cols}
                for fk in d.get("fks", []):
                    props.setdefault("fk_" + fk, {})["description"] = f"Note:\nThis is a Foreign Key to `{fk}.id`.<fk table='{fk}' column='id'/>"
                defs[name] = {"properties": props}
            return self._send(200, {"definitions": defs})
        if t not in DB:
            return self._send(404, {"message": "no table"})
        q = urllib.parse.parse_qs(u.query)
        rows = list(DB[t]["rows"])
        if "order" in q:
            for part in reversed(q["order"][0].split(",")):
                col = part.split(".")[0]
                rows.sort(key=lambda r: (r.get(col) is None, str(r.get(col)).zfill(20) if isinstance(r.get(col), int) else str(r.get(col))))
        off, lim = int(q.get("offset", ["0"])[0]), int(q.get("limit", ["1000000"])[0])
        return self._send(200, rows[off:off + lim])

    def do_POST(self):
        if not self._auth():
            return
        u = urllib.parse.urlparse(self.path)
        t = u.path[len("/rest/v1/"):]
        if t not in DB:
            return self._send(404, {"message": "no table"})
        pk = urllib.parse.parse_qs(u.query).get("on_conflict", [""])[0].split(",")
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", "0"))).decode())
        for fk in DB[t].get("fks", []):
            ids = {r.get("id") for r in DB.get(fk, {}).get("rows", [])}
            for r in body:
                if r.get(fk + "_id") is not None and r[fk + "_id"] not in ids:
                    return self._send(409, {"message": "foreign key"})
        idx = {tuple(r.get(c) for c in pk): i for i, r in enumerate(DB[t]["rows"])}
        for r in body:
            k = tuple(r.get(c) for c in pk)
            if k in idx and pk != [""]:
                DB[t]["rows"][idx[k]] = r
            else:
                DB[t]["rows"].append(r)
        return self._send(201)


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
