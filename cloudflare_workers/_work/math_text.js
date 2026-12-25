// ==== math_text.js: formulas readable in Telegram (plain Unicode; Telegram can't render LaTeX) ====
// mtFormat(text): LaTeX / caret notation / chemical formulas → Unicode (H₂O, x², √x, a/b, →, ×, Δ …). Pure, safe on any text.
const MT_SUP = { "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹", "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", n: "ⁿ", i: "ⁱ", x: "ˣ", y: "ʸ", a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", k: "ᵏ", m: "ᵐ", t: "ᵗ", "°": "°" };
const MT_SUB = { "0": "₀", "1": "₁", "2": "₂", "3": "₃", "4": "₄", "5": "₅", "6": "₆", "7": "₇", "8": "₈", "9": "₉", "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎", a: "ₐ", e: "ₑ", o: "ₒ", x: "ₓ", h: "ₕ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", p: "ₚ", s: "ₛ", t: "ₜ", i: "ᵢ", r: "ᵣ", v: "ᵥ" };
const MT_SYM = {
  times: "×", cdot: "·", div: "÷", pm: "±", mp: "∓", le: "≤", leq: "≤", ge: "≥", geq: "≥", ne: "≠", neq: "≠", approx: "≈", sim: "~", equiv: "≡", propto: "∝",
  infty: "∞", to: "→", rightarrow: "→", Rightarrow: "⇒", leftarrow: "←", leftrightarrow: "↔", rightleftharpoons: "⇌", longrightarrow: "⟶", uparrow: "↑", downarrow: "↓",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", varepsilon: "ε", theta: "θ", lambda: "λ", mu: "μ", nu: "ν", pi: "π", rho: "ρ", sigma: "σ", tau: "τ", phi: "φ", varphi: "φ", omega: "ω", eta: "η", zeta: "ζ", kappa: "κ", chi: "χ", psi: "ψ", xi: "ξ",
  Delta: "Δ", Gamma: "Γ", Theta: "Θ", Lambda: "Λ", Sigma: "Σ", Pi: "Π", Phi: "Φ", Omega: "Ω", Psi: "Ψ",
  sum: "∑", prod: "∏", int: "∫", partial: "∂", nabla: "∇", degree: "°", circ: "°", angle: "∠", perp: "⊥", parallel: "∥", in: "∈", notin: "∉", subset: "⊂", cup: "∪", cap: "∩", emptyset: "∅", forall: "∀", exists: "∃",
  therefore: "∴", ldots: "…", cdots: "⋯", dots: "…", quad: " ", qquad: "  ", ",": " ", ";": " ", "!": "", left: "", right: "", displaystyle: "", limits: "", "%": "%",
  sin: "sin", cos: "cos", tan: "tan", cot: "cot", log: "log", ln: "ln", lim: "lim", max: "max", min: "min", exp: "exp",
};
// element symbols, so ordinary words/codes (A4, MP3) are not subscripted
const MT_EL = new Set("H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Ag Cd Sn Sb I Xe Cs Ba Pt Au Hg Pb Bi U Ra Rn Li".split(" "));

function mtMap(s, table) {
  const out = [];
  for (const ch of String(s)) { if (table[ch] === undefined) return null; out.push(table[ch]); }
  return out.join("");
}
function mtScript(base, raw, table, mark) {
  const s = String(raw).replace(/\s+/g, "");
  const m = mtMap(s, table);
  if (m !== null) return base + m;
  return base + mark + (s.length > 1 ? `(${s})` : s); // no Unicode form → x^(ab) stays readable
}
function mtGroup(s, i) { // balanced {...} starting at s[i] === "{"
  let d = 0;
  for (let j = i; j < s.length; j++) { if (s[j] === "{") d++; else if (s[j] === "}" && --d === 0) return [s.slice(i + 1, j), j + 1]; }
  return null;
}
function mtLatex(src) {
  let s = String(src);
  // \frac{a}{b}, \dfrac, \tfrac  → (a)/(b) (no parens for simple parts)
  for (let guard = 0; guard < 40; guard++) {
    const k = s.search(/\\[dt]?frac\s*\{/);
    if (k < 0) break;
    const open = s.indexOf("{", k);
    const a = mtGroup(s, open); if (!a) break;
    let p = a[1]; while (s[p] === " ") p++;
    const b = s[p] === "{" ? mtGroup(s, p) : null; if (!b) break;
    const wrap = (x) => (/^(?:\d+(?:\.\d+)?|[A-Za-z]+[\u00B2\u00B3\u00B9\u2070-\u209F]*|√\w+)$/.test(x) ? x : `(${x})`);
    s = s.slice(0, k) + wrap(a[0]) + "/" + wrap(b[0]) + s.slice(b[1]);
  }
  s = s.replace(/\\sqrt\s*\[([^\]]+)\]\s*\{([^{}]*)\}/g, (_, n, x) => `${mtMap(n, MT_SUP) || n}√(${x})`)
    .replace(/\\sqrt\s*\{([^{}]*)\}/g, (_, x) => (/^\w+$/.test(x) ? `√${x}` : `√(${x})`))
    .replace(/\\(?:text|mathrm|mathbf|mathit|operatorname|textbf|vec|overline|bar|hat)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\ce\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\([A-Za-z]+|[,;!%])( (?=[A-Za-z]))?/g, (m, w, sp) => (MT_SYM[w] === undefined ? m : MT_SYM[w] + (sp && !/^[\u0370-\u03FF]$/.test(MT_SYM[w]) ? " " : "")));
  s = s.replace(/([^\s^_]?)\^\s*\{([^{}]*)\}/g, (_, b, x) => mtScript(b, x, MT_SUP, "^"))
    .replace(/([^\s^_]?)_\s*\{([^{}]*)\}/g, (_, b, x) => mtScript(b, x, MT_SUB, "_"))
    .replace(/([A-Za-z0-9)\]])\^([+\-−]?\d+[+\-]?|[a-z])(?![A-Za-z0-9])/g, (_, b, x) => mtScript(b, x, MT_SUP, "^"))
    .replace(/([A-Za-z)\]])_(\d+|[a-z])(?![A-Za-z0-9])/g, (_, b, x) => mtScript(b, x, MT_SUB, "_"));
  return s.replace(/[{}]/g, "");
}
function mtChem(s) { // H2O, CO2, C6H12O6, H2SO4, Ca(OH)2, SO4^2- → subscripts
  return s.replace(/(?<![A-Za-z0-9_\/.:@#])(\d{0,2}(?:\(?(?:[A-Z][a-z]?)+\d*\)?\d*){1,8})(?![A-Za-z0-9])/g, (tok) => {
    if (!/\d/.test(tok) || !/[A-Z]/.test(tok)) return tok;
    const els = tok.replace(/[()\d]/g, "").match(/[A-Z][a-z]?/g) || [];
    if (!els.length || !els.every((e) => MT_EL.has(e))) return tok;
    return tok.replace(/(?<=[A-Za-z)])\d+/g, (d) => mtMap(d, MT_SUB));
  });
}
function mtFormat(text) {
  let s = String(text || "");
  if (!s) return s;
  // math delimiters: $$..$$, \[..\], \(..\), $..$ → converted content, delimiters dropped
  s = s.replace(/\$\$([\s\S]+?)\$\$/g, (_, x) => mtLatex(x))
    .replace(/\\\[([\s\S]+?)\\\]/g, (_, x) => mtLatex(x))
    .replace(/\\\(([\s\S]+?)\\\)/g, (_, x) => mtLatex(x))
    .replace(/(^|[^\\\d])\$([^$\n]{1,200}?)\$/g, (_, p, x) => p + mtLatex(x));
  if (/\\[A-Za-z]|[\^_]\{|[A-Za-z0-9)]\^[-+\w]|[A-Za-z)]_\w/.test(s)) s = mtLatex(s); // bare LaTeX outside delimiters
  s = mtChem(s);
  return s.replace(/ ?-+> ?/g, " → ").replace(/<-+>/g, "⇌").replace(/\s{3,}/g, "  ");
}
// appended to every model instruction (text, photo, voice): write formulas the way Telegram can show them
const MT_RULE = "\n\nفرمول‌ها: تلگرام LaTeX نشان نمی‌دهد. هر فرمولی که لازم است (ریاضی، فیزیک، شیمی، زیست؛ حتی ساده‌ها مثل چگالی ρ = m/V با یکای kg/m³، فشار P = F/A، سرعت v = Δx/Δt، نیرو F = ma، انرژی K = ½mv²، چگالی محلول، غلظت مولار M = n/V) را کامل و با نمادهای یونیکد و دقیق با همهٔ عناصرش بنویس: زیروند و بالاوند واقعی (H₂O، CO₂، C₆H₁₂O₆، SO₄²⁻، x²، 10⁻³، v₀)، کسر با / و پرانتز، √، ×، ÷، ±، ≤، ≥، →، ⇌، Δ، π، θ، λ. هیچ $ یا \\frac یا ``` ننویس. هر فرمول را در خط جدا بنویس و بعد معنی هر نماد و یکایش را بگو. معادلهٔ شیمیایی را موازنه‌شده و با حالت (s)/(l)/(g)/(aq) بنویس.";
