# Rebuilds deployable Worker bundles from _work/ sources.
# Usage (from /cloudflare_workers): python3 _work/build.py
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

bot_src = (W / "bot.src.js").read_text(encoding="utf-8")
bot_out_dir = R / "2_bot_worker"
bot_out_dir.mkdir(parents=True, exist_ok=True)
(bot_out_dir / "index.js").write_text(
    bot_src + "\nconst APP_HTML = String.raw`" + app + "`;\n",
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
admin_path.write_text(admin_src[:a] + ui.rstrip("\n") + "\n" + admin_src[b:], encoding="utf-8")

print("built: 2_bot_worker/index.js, 2_bot_worker/app.html, 3_admin_worker/admin.js")
