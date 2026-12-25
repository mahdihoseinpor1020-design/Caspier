import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
const src = fs.readFileSync(new URL("./math_text.js", import.meta.url), "utf8");
const { mtFormat, MT_RULE } = new Function(src + "\nreturn { mtFormat, MT_RULE };")();
const cases = [
  ["فرمول آب H2O است", "فرمول آب H₂O است"],
  ["گلوکز C6H12O6 و Ca(OH)2", "گلوکز C₆H₁₂O₆ و Ca(OH)₂"],
  ["$$E = mc^2$$", "E = mc²"],
  ["$v = v_0 + at$", "v = v₀ + at"],
  ["\\frac{1}{2}mv^2", "1/2mv²"],
  ["$\\Delta x = \\frac{v^2 - v_0^2}{2a}$", "Δx = (v² - v₀²)/(2a)"],
  ["$SO_4^{2-}$", "SO₄²⁻"],
  ["2H2 + O2 -> 2H2O", "2H₂ + O₂ → 2H₂O"],
  ["\\sqrt{x}", "√x"],
  ["$\\rho = \\frac{m}{V}$ یکا kg/m^3", "ρ = m/V یکا kg/m³"],
  ["$P = \\frac{F}{A}$", "P = F/A"],
  ["10^{-3} \\times 5", "10⁻³ × 5"],
  ["ساعت 18 و کاغذ A4 و MP3", "ساعت 18 و کاغذ A4 و MP3"],
  ["F = k \\frac{q_1 q_2}{r^2}", "F = k (q₁ q₂)/(r²)"],
];
test("formulas become readable Unicode", () => { for (const [a, b] of cases) assert.equal(mtFormat(a), b, a); });
test("idempotent and safe", () => { for (const [, b] of cases) assert.equal(mtFormat(b), b); assert.equal(mtFormat(""), ""); assert.match(MT_RULE, /H₂O/); });
