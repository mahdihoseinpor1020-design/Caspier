#!/usr/bin/env python3
"""Adds the Gemini US-egress Durable Object binding to the Pages project's configuration, keeping everything else.

Used by the deploy workflow:
  npx wrangler pages download config <project>     # the project's CURRENT dashboard settings -> wrangler.toml
  python3 tools/pages-egress-config.py wrangler.toml <project> > wrangler.json
  (then `wrangler pages deploy` from this folder uses wrangler.json, so the binding is created)

A Pages Wrangler file becomes the source of truth for the project's settings, which is why it starts from the
downloaded settings (compatibility date/flags, plain variables, other bindings) instead of a hand-written file.
Secrets are not part of the file and are not touched. Exit code 2 = cannot build a safe file -> the workflow
deploys exactly as before (no file) and the platform keeps its signed-endpoint / direct fallback.
"""
import json
import sys

try:
    import tomllib
except ModuleNotFoundError:  # Python < 3.11
    sys.exit(2)

BINDING = {"name": "GEMINI_EGRESS", "class_name": "GeminiEgress", "script_name": "caspier"}
NON_INHERITABLE = ("vars", "d1_databases", "durable_objects", "hyperdrive", "kv_namespaces", "queues",
                   "r2_buckets", "vectorize", "services", "analytics_engine_datasets", "ai")


def add_binding(section):
    do = section.setdefault("durable_objects", {})
    if not isinstance(do, dict):
        raise ValueError("durable_objects is not a table")
    lst = [b for b in do.get("bindings", []) if b.get("name") != BINDING["name"]]
    lst.append(dict(BINDING))
    do["bindings"] = lst


def build(cfg, project, script="caspier", out_dir="./dist"):
    if not cfg.get("compatibility_date"):
        raise ValueError("no compatibility_date in the downloaded settings")
    BINDING["script_name"] = script
    cfg["name"] = project
    cfg["pages_build_output_dir"] = out_dir
    cfg.pop("$schema", None)
    add_binding(cfg)
    # an environment that overrides any non-inheritable key must list them all, so it needs the binding too
    for env_name, env_cfg in (cfg.get("env") or {}).items():
        if isinstance(env_cfg, dict) and any(k in env_cfg for k in NON_INHERITABLE):
            add_binding(env_cfg)
    return cfg


def main(argv):
    if len(argv) < 3:
        print("usage: pages-egress-config.py <downloaded wrangler.toml> <pages project> [bot script name] [output dir]", file=sys.stderr)
        return 2
    try:
        with open(argv[1], "rb") as f:
            cfg = tomllib.load(f)
        out = build(cfg, argv[2], argv[3] if len(argv) > 3 else "caspier", argv[4] if len(argv) > 4 else "./dist")
    except Exception as e:  # noqa: BLE001 - any doubt means: deploy without a config file
        print(f"pages-egress-config: {type(e).__name__}: {e}", file=sys.stderr)
        return 2
    json.dump(out, sys.stdout, indent=2, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
