# AI eval (کاسپیر)

`questions.tsv` holds 200 reference questions (biology, chemistry, physics, math, Persian literature, Arabic,
religion, English; grades 10-12), 25 per subject, each with the key facts a good answer must contain. The facts are
written from well-established curriculum knowledge, not copied from any textbook.

Format (one line, TAB-separated): `subject  grade  question  facts`
- facts are separated by ` ; `; inside a fact ` & ` means "all of", `|` means "any of"
- matching ignores spaces, ZWNJ, diacritics, Arabic ي/ك, Persian digits and case; a Latin word must be whole; `*ing` = any word ending in -ing

Run:
- `node tools/eval/run-eval.mjs --self-test` — checks the set and the scorer (runs in the QA workflow)
- live: GitHub → Actions → **AI eval (manual)** → Run workflow. Needs the secret `CASPIER_EVAL_SESSION`
  (session cookie of an approved test account). Optional repository variable `CASPIER_EVAL_URL`.
  The summary lands on the run page; full answers in the `caspier-ai-eval` artifact.
- locally: `CASPIER_EVAL_SESSION=… node tools/eval/run-eval.mjs --subject math --limit 10`

Score = share of key facts covered per answer, averaged. A question passes at 60%.
