# Rebuilds deployable Worker bundles from _work/ sources.
# Usage (from /cloudflare_workers): python3 _work/build.py
import hashlib
import json
import pathlib

W = pathlib.Path(__file__).resolve().parent
R = W.parent

contours = json.loads((W / "contours.json").read_text(encoding="utf-8"))
app = (W / "app2.html").read_text(encoding="utf-8")
app = (
    app.replace("__C0__", contours["b64"][0])
    .replace("__C1__", contours["b64"][1])
    .replace("__N0__", str(contours["pts"][0]))
    .replace("__N1__", str(contours["pts"][1]))
)
assert "`" not in app and "${" not in app, "backtick or ${ inside app2.html breaks String.raw embedding"

captcha_html = (W / "captcha.html").read_text(encoding="utf-8")
assert "`" not in captcha_html and "${" not in captcha_html, "backtick or ${ inside captcha.html breaks String.raw embedding"

engine = (W / "bc_engine.js").read_text(encoding="utf-8").rstrip("\n") + "\n"
BC_START = "// ==== BC_ENGINE (generated from _work/bc_engine.js; do not edit here) ===="
BC_END = "// ==== /BC_ENGINE ===="

bot_src = (W / "bot.src.js").read_text(encoding="utf-8")
for extra in ("math_text.js", "learn_port.js", "bot.pro.js", "coach.js", "curriculum_bot.js", "tutor_core.js", "tutor_bot.js", "chatfx.js", "live_relay.js", "gemini_egress.js", "infra.js", "feedback.js", "rtl_text.js", "maintenance.js", "captcha.js", "admin_overrides.js", "exams_bot.js", "reactions.js", "wellbeing_core.js", "planner_plus.js", "planner_core.js", "planner_bot.js", "coach_skills.js", "think.js", "flow_exit.js", "wellbeing_bot.js", "stability.js"):
    bot_src = bot_src.rstrip("\n") + "\n\n" + (W / extra).read_text(encoding="utf-8")
bot_out_dir = R / "2_bot_worker"
bot_out_dir.mkdir(parents=True, exist_ok=True)
# security guard (rate limits, AI prompt-injection guard, payment checks, account erase) — kept on its own line on purpose
bot_src = bot_src.rstrip("\n") + "\n\n" + (W / "security_guard.js").read_text(encoding="utf-8")
# «پروندهٔ من»: the SHARED learner model (the platform's own file, one source for both) + the bot's onboarding and nightly job
ACA_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "57-academic-engine.mjs"
PQ_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "59-priority-infra.mjs"
bot_src = bot_src.rstrip("\n") + "\n\n" + ACA_SRC.read_text(encoding="utf-8").rstrip("\n") + "\n\n" + PQ_SRC.read_text(encoding="utf-8").rstrip("\n")
LM_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "58-learner-model.mjs"
bot_src = bot_src.rstrip("\n") + "\n\n" + LM_SRC.read_text(encoding="utf-8").rstrip("\n") + "\n\n" + (W / "personal.js").read_text(encoding="utf-8")
# legal: the SAME documents the platform's /terms and /privacy pages render (one source), then the bot's commands + one-time notice
LEGAL_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "62-legal-text.mjs"
bot_src = bot_src.rstrip("\n") + "\n\n" + LEGAL_SRC.read_text(encoding="utf-8").rstrip("\n") + "\n\n" + (W / "legal.js").read_text(encoding="utf-8")
# the agent: ONE action registry shared with the platform (its own file, verbatim) + the bot's handlers / confirm flow / audit
AGR_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "65-agent.mjs"
# Konkur analytics + تراز / rank ranges: the platform's own file (verbatim, one source) before the bot's agent handlers use it
RK_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "66-rank.mjs"
# fast voice: the platform's own file (verbatim, one source) — sentence chunker, streamed spoken turn, speech + cache, WAV
VF_SRC = R.parent / "platform" / "caspier-server" / "worker" / "parts" / "56-voice-fast.mjs"
bot_src = bot_src.rstrip("\n") + "\n\n" + AGR_SRC.read_text(encoding="utf-8").rstrip("\n") + "\n\n" + RK_SRC.read_text(encoding="utf-8").rstrip("\n") + "\n\n" + (W / "agent_bot.js").read_text(encoding="utf-8") + "\n\n" + (W / "memory_bot.js").read_text(encoding="utf-8")
# spoken answers in chat («ویس بده», «همیشه صوتی جواب بده»): the shared fast-voice part + the bot's handler
bot_src = bot_src.rstrip("\n") + "\n\n" + VF_SRC.read_text(encoding="utf-8").rstrip("\n") + "\n\n" + (W / "opus_voice.js").read_text(encoding="utf-8").rstrip("\n") + "\n\n" + (W / "voice_reply.js").read_text(encoding="utf-8")
(bot_out_dir / "index.js").write_text(
    bot_src + "\n" + BC_START + "\n" + engine + BC_END + "\n" + "\nconst APP_HTML = String.raw`" + app + "`;\n"
    + "\nconst CAPTCHA_HTML = String.raw`" + captcha_html + "`;\n",
    encoding="utf-8",
)
(bot_out_dir / "app.html").write_text(app, encoding="utf-8")

ui = (W / "admin_ui.html").read_text(encoding="utf-8")
assert "`" not in ui and "${" not in ui, "backtick or ${ inside admin_ui.html breaks String.raw embedding"

admin_path = R / "3_admin_worker" / "admin.js"
admin_src = admin_path.read_text(encoding="utf-8")
marker_start = "const HTML = String.raw`"
a = admin_src.index(marker_start) + len(marker_start)
b = admin_src.index("</html>", a) + len("</html>")
admin_src = admin_src[:a] + ui.rstrip("\n") + admin_src[b:]
if BC_START in admin_src:
    s0 = admin_src.index(BC_START)
    s1 = admin_src.index(BC_END, s0) + len(BC_END)
    admin_src = admin_src[:s0] + BC_START + "\n" + engine + BC_END + admin_src[s1:]
else:
    admin_src = admin_src.rstrip("\n") + "\n\n" + BC_START + "\n" + engine + BC_END + "\n"
# Admin Pro (roles, dashboard, users, usage, content, payments, broadcast segments, system) + its panel page
PRO_START = "// ==== ADMIN_PRO (generated from _work/admin_pro.js + _work/admin_pro_ui.html; do not edit here) ===="
PRO_END = "// ==== /ADMIN_PRO ===="
pro_js = (W / "admin_pro.js").read_text(encoding="utf-8").rstrip("\n")
pro_ui = (W / "admin_pro_ui.html").read_text(encoding="utf-8").rstrip("\n")
assert "`" not in pro_ui and "${" not in pro_ui, "backtick or ${ inside admin_pro_ui.html breaks String.raw embedding"
pro_build = hashlib.sha256((pro_js + pro_ui + ui).encode("utf-8")).hexdigest()[:10]
pro_ui = pro_ui.replace("__PRO_BUILD__", pro_build)
pro_block = PRO_START + "\n" + pro_js.replace('"__PRO_BUILD__"', '"' + pro_build + '"') + "\n\nconst PRO_HTML = String.raw`" + pro_ui + "`;\n" + PRO_END
if PRO_START in admin_src:
    s0 = admin_src.index(PRO_START)
    s1 = admin_src.index(PRO_END, s0) + len(PRO_END)
    admin_src = admin_src[:s0] + pro_block + admin_src[s1:]
else:
    admin_src = admin_src.rstrip("\n") + "\n\n" + pro_block + "\n"
admin_path.write_text(admin_src, encoding="utf-8")

print("built: 2_bot_worker/index.js, 2_bot_worker/app.html, 3_admin_worker/admin.js")
