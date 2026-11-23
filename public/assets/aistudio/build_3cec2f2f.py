# Rebuilds the deployable files from the sources in this folder.
#   python3 _work/build.py            (run from MAZ_FINAL)
import json, re, pathlib
W = pathlib.Path(__file__).parent; R = W.parent
c = json.load(open(W / "contours.json"))
app = (W / "app2.html").read_text(encoding="utf-8")
app = (app.replace("__BG__", (W / "ocean.b64").read_text()).replace("__C0__", c["b64"][0]).replace("__C1__", c["b64"][1])
          .replace("__N0__", str(c["pts"][0])).replace("__N1__", str(c["pts"][1])))
assert "`" not in app and "${" not in app, "backtick or ${ inside the HTML breaks the String.raw embedding"
(R / "2_bot_worker" / "index.js").write_text((W / "bot.src.js").read_text(encoding="utf-8") + "\nconst APP_HTML = String.raw`" + app + "`;\n", encoding="utf-8")
(R / "2_bot_worker" / "app.html").write_text((W / "app2.html").read_text(encoding="utf-8"), encoding="utf-8")
ui = (W / "admin_ui.html").read_text(encoding="utf-8")
assert "`" not in ui and "${" not in ui
p = R / "3_admin_worker" / "admin.js"; s = p.read_text(encoding="utf-8")
a = s.index("const HTML = String.raw`") + len("const HTML = String.raw`"); b = s.index("</html>", a) + len("</html>")
p.write_text(s[:a] + ui.rstrip("\n") + "\n" + s[b:], encoding="utf-8")
print("built: 2_bot_worker/index.js, 3_admin_worker/admin.js")
