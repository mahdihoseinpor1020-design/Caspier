# کاسپیر — یادداشت پروژه

## هویت برند (۲۰۲۶-۱۱-۲۰) — تصمیم نهایی کاربر
- **اسم:** کاسپیر / Caspier. **لوگو:** کاشی مشکی با چشم سفید (فایل‌های کاربر: `IMG_1756.png`، `کاسپیر.html`).
- **شخصیت:** خودِ لوگو زنده است (`app/modules/caspier-mark.js`): ۱۵ حالت — idle، listening، thinking، searching، speaking، happy، success، surprised، confused، sad، error، sleep، curious، love، skeptical.
- **بیت‌ها:** `mark` (لوگوی کوچک هدر) · `orb`/`hero` (حضور بزرگ؛ hero با «بیدار شدن» شروع می‌شود) · `think` `work` `solve` `listen` `speak` (لودرها) · `still` (یک فریم آرام).
- **کیفیت:** high → low (۳۰fps، بدون دانه/درخشش/موج) → static. دستگاه ضعیفِ خودکار = low؛ «کم‌مصرف» یا «حرکت ثابت» انتخاب‌شده = static؛ تب پنهان = هیچ؛ بیرون از صفحه = خواب.
- **ولکام:** اشیای یادگیری از شکاف چشم بیرون می‌آیند (`welcome13.js`، هندسه در واحدهای لوگو).
- **امنیت:** هیچ کلید API در کد کلاینت نیست (`ai-config.js` عمداً خالی)؛ اپ فقط به نشستِ تأییدشده داده می‌شود (گیت).
- **هشدار حقوقی (یادآوری):** نزدیکیِ «Caspier» به نشانِ CASPER در نرم‌افزار (کلاس ۹/۴۲) → استعلام رسمی + جستجوی تصویرِ لوگو (Google Lens / TinEye / پایگاه WIPO) قبل از انتشار عمومی.
> این فایل «حافظهٔ من» است. هر بار که کاری انجام می‌دهم اینجا ثبت می‌شود.
> وقتی کاربر بعد از ریست محدودیت گفت «ادامه بده»: ۱) این فایل را کامل بخوان ۲) بخش «🔖 نقطهٔ توقف» را ببین ۳) دقیقاً از همان‌جا با همان انرژی ادامه بده.
> آخرین به‌روزرسانی: 2026-11-08 ~21:10 (Asia/Tehran)

---

## 0) قراردادهای کاربر (غیرقابل‌تغییر)
- زبان گفتگو: **فارسی**. کاربر: hsm01424@gmail.com
- می‌خواهد من **به‌عنوان مسئول کل طراحی** عمل کنم و بر **Apple HIG / Liquid Glass / Dynamic Island / SwiftUI-style motion** مسلط باشم.
- **کیفیت، بدون‌باگ بودن و دقت** از همه چیز مهم‌تر است. «بی‌نظیر» و با خلاقیت بالا.
- **به هسته‌ی اصلی، گزینه‌ها (options) و نام‌ها دست نزن.** (منطق یادگیری، ایجنت، ابزارها، نام‌ها، متن‌های محصول، داده‌ها، امنیت.) فقط لایه‌ی طراحی/انیمیشن/ساختار نمایشی بازطراحی می‌شود.
- هر جا گنگ بود **بپرس**. می‌توانم خودم بگردم (Pinterest، Apple Developer، …).
- باید «نویگیشن بار، انیمیشن‌هایش، انیمیشن تایپ کردن، اکشن‌بار با Dynamic Island اپل، لوگوی متحرک شبیه Grok bot» را بازطراحی کنم.
- لوگو: **لوگوی کاسپیر** — کاشیِ مشکی با یک «چشم» سفید (دو عدسی بالا/پایین با یک شکاف). از ۲۰۲۶-۱۱-۲۰ فقط همین است؛ هیچ ردی از هویت قبلی نمانده.
- محدودیت (limit) ممکن است وسط کار قطع شود → همیشه بعد از هر گام این فایل را به‌روز کن.

## 1) پروژه چیست
- **کاسپیر (Caspier)** — «همراه هوشمند یادگیری»؛ مربی هوش مصنوعی آزمون برای دانش‌آموز فارسی‌زبان. RTL، `lang=fa`.
- نسخه‌ی فعلی: **v12.6** (RELEASE-v11.txt تاریخچه‌ی v11→v12.6 را دارد).
- ۵ ویو: **خانه (home)، تمرین (practice)، کاسپیر (coach)، پیشرفت/اطلس (progress)، پروفایل (profile)**. + مودال‌ها (سوال، آزمون، مرور، طرح مطالعه، آزمایشگاه اشتباهات)، تنظیمات، onboarding.
- ابزارهای اکشن‌بار (Island): **تایمر، تنفس، شمارنده، یادداشت، چک‌لیست، کارنامه، قدم بعدی** (+ نتیجه/خطا/مسیر). نام‌ها دست‌نخورده بمانند.
- ایجنت فارسی با دستور («شمارنده باز کن»، «حالت تاریک فعال کن»…) → نباید خراب شود.

## 2) ساختار کد و ساخت (build)
- ریشه‌ی کار: `/home/claude/caspier-src/` (از zip آپلودی `caspier-v12_7.zip` باز شد). کپی بی‌دست‌خورده‌ی baseline: `scratchpad/baseline-copy/`.
- منابع: `app/index.template.html` (۱۷۸KB، CSS اصلی inline در آن) + `app/modules/*.js` + `app/v10.css`, `app/refined.css`, `app/v12.css` + `app/fonts/*`.
- ساخت: `node app/build.mjs` → `src/caspierHtml.js` (+ `src/csp.js`). فایل `caspier-v12-standalone.html` باید **عین** `caspierHtml.js`.default باشد (tools/verify-all.sh همین را چک می‌کند). ساخت **deterministic** است.
- تست: `node --test app/tests/*.test.cjs` → **baseline: 103/103 pass**. + `tools/sec-scan.mjs`، `tests/browser/adversarial_browser.py`.
- ⚠ **CSP سخت‌گیرانه**: `script-src` فقط هش sha256 اسکریپت‌های inline (build خودکار حساب می‌کند)، **بدون unsafe-inline برای اسکریپت**، `style-src 'unsafe-inline'` مجاز، `font-src data:`، `img-src data: blob:`، `require-trusted-types-for 'script'` با policy `caspier-parse` ⇒ **هیچ `innerHTML` خام، هیچ inline handler (`onclick`)**؛ از `data-on-*` + action-bus و پاک‌ساز html-guard استفاده شود. تست R8 این را قفل کرده.
- iframe sandbox="allow-scripts" فقط. هیچ شبکه‌ای جز ویکی‌پدیا. فونت‌ها local (Noto Sans Arabic به نام Vazirmatn، Naskh برای خواندن).
- `<html>` attrs: `data-theme` (light پیش‌فرض/dark)، `data-accent=blue`، `data-glass=liquid`، `data-nav=bottom|left|right`، `data-perf=lite|…`، `data-density`، `data-radius`، `data-font`، `data-wallpaper=aurora`، `data-cards=raised`… و `body.motion-still` (حرکت خاموش)، `html[data-perf=lite]` (blur/anim خاموش) — **باید همه را رعایت کنم**.
- ناوبری فعلی: `<nav class="mainnav sidenav">` (دسکتاپ) و `<nav class="mainnav bottomnav">` (موبایل) با `button.nav-item[.active]`؛ `glass.js` یک `.lg-ind` (حباب لیکوئید) و magnification دارد؛ `--nav-g` ارتفاع ماسک ambient.
- ⚠ **CSS چندلایه و پر از `!important`**: v10.css → refined.css → v12.css (+CSS درون template). جنگ override دارد. استراتژی من: یک **لایه‌ی v13 تمیز** (توکن‌ها + کامپوننت‌ها) و آرام‌آرام حذف overrideهای قدیمی فقط برای سطوحی که بازطراحی می‌کنم.
- لوگو: `modules/logo.js` + `modules/caspier-mark.js` (موتور شخصیت زنده، حدود ۲۰KB، بدون هیچ دارایی تصویری). لوگو دقیقاً از همان مسیرهای برداری رسم می‌شود؛ حالت «رها» = خودِ لوگو.
- Island فعلی: `modules/island.js` (حالت‌ها: hidden → compact pill → expanded؛ split-bubble برای تایمر؛ تایمر با endAt ماندگار؛ رقم‌های rolling `.dg`). `timer-alarm.js` آلارم.
- هنگام تغییر: همیشه rebuild + sync standalone + تست‌ها + تست مرورگر (Playwright/Chromium نصب است، `require('playwright')`).

## 3) تحلیل مرجع‌ها (آنچه یاد گرفتم)

### تصویر ۱ — اپ سلامت روان (Hey Mia)
- پس‌زمینه: **gradient mesh** از سیاه (بالا) → آبی مایل به خاکستری → آبی روشن (#4F80DC تقریبی) پایین؛ نرم، بدون نویز.
- آواتار دایره‌ای کوچک بالا-چپ متن؛ تیتر **دو‌رنگ**: خط اول کم‌رنگ شفاف (white ~55%)، خط دوم سفید پررنگ؛ تایپوگرافی بزرگ ۳۲-۳۴px، tracking منفی.
- فیلد ورودی **pill شیشه‌ای** (blur + حاشیه‌ی hairline سفید ۲۰٪ + پر شدن سفید ۸٪) با آیکن sparkle ✦ و placeholder («Tell me how you feel»).
- پایین: handle «Explore practices» با chevron ^ → sheet کشیدنی. دکمه‌ی گرد شیشه‌ای منو بالا-راست.
### تصویر ۲ — GD (فیتنس/آب/قدم)، ۳ صفحه
- پایه مشکی؛ **یک** رنگ تاکیدی در هر صفحه (سبز نعنایی، نارنجی، آبی). نمودار میله‌ای تیره با **فقط میله‌ی امروز پررنگ/رنگی**.
- کارت‌های شیشه‌ای با glow رنگی نرم از گوشه (radial، blur زیاد)، اعداد **بسیار بزرگ** (6,090 / 1250 ml) با واحد کوچک کنارش، فونت هندسی (Space Grotesk/Syne مانند).
- نوار پیشرفت: بخش پر = رنگ blur شده‌ی گرم؛ بخش باقی = **خط‌های عمودی ریز** (striped track). 
- سگمنت D/W/M، pagination dots، کارت‌های زرد/سبز لیمویی با متن insight (accent قوی روی مشکی).
- توده‌ی لایه‌ای: عدد بزرگ blur شده پشت شیشه‌ی بطری = عمق (depth) با لایه‌بندی.
### تصویر ۳ — Proxima (چت AI)
- خانه: mesh بنفش→مشکی؛ تیتر دو‌رنگ («Hello **Ansh**» با نام رنگی)؛ کارت‌های پیشنهاد **#1C1C1E-ish شعاع ۲۴** (متن + آیکن گرد در گوشه)؛ ردیف ابزار (آپلود/دوربین/میکروفون) در pill؛ ورودی بزرگ.
- چت: mesh آبی بالا محو در مشکی؛ «You / Proxima» با آواتار؛ پاسخ ساده؛ نوار actions (👍 👎 ✎ ⋮)؛ composer pill پایین با آیکن‌ها.
### تصویر ۴ — ۱۲ ویجت Dynamic Island/Live Activity (pill-cards سیاه، نسبت ~۲.۶:۱، شعاع ~۴۰px)
BikeMate(موجودی+نقشه)، ۲۷ day streak (۴ حلقه‌ی Done)، مترو (ردیف‌های رنگی)، هزینه‌ی ماه، audiobook progress، heart-rate sync (میله‌های رنگی+ایموجی)، باتری Oculus (حلقه‌های اطراف تصویر)، **شمارنده‌ی ذکر (۱۲۸ مهره‌ی دایره‌ای)**، نتیجه‌ی live تنیس، **transcription با chipهای «Please repeat / Got it»**، UV index (میله‌ها با رنگ تدریجی)، ماشین لباس‌شویی (segmented control + pause).
→ نقشه‌ی ایده برای ابزارهای کاسپیر: شمارنده↔مهره‌ها | تایمر↔segmented+pause+حلقه | هدف روزانه/streak↔۴ حلقه | کارنامه↔میله‌های UV | قدم بعدی↔ردیف‌ها+chip | یادداشت↔transcript+chip | تنفس↔حلقه‌ی تنفسی.
### تصویر ۵ و ۶ — لوگو
- ۵: لوگوی اصلی (سر آبی خط‌دار، نیمه‌ی باز با mark مارپیچ، جوانه‌ی سبز).
- ۶: لوگو به‌عنوان **hub** در مرکز کارت سفید، با فلش به آیکن‌های سه‌بعدی براق (ساعت زنگی بنفش، کلیپ‌بورد+مداد، دفتر آبی، عینک، دفتر سبز فنری، تقویم، مداد قرمز). → ایده: لوگو مرکز «ابزارها»؛ ابزارها با شروع انیمیشن از لوگو بیرون می‌آیند (orbit/burst).

### ویدیو ۱ (9s، 738×1336) — پیل ناوبری مورف‌شونده + حالت Thinking
- لوگوی AI (مثلث در دایره + «AI») + glow آبی از بالا؛ «Thinking» با **۵ نقطه‌ی موجی**.
- نوار پایین: ابتدا **پیل سیاه Dynamic-Island** با فقط یک نقطه → عرض باز می‌شود، نقطه به دایره‌ی سفید **انتخاب‌شده با آیکن خانه** تبدیل می‌شود، بقیه‌ی آیتم‌ها (نقطه، آدمک، ⋮) **stagger** محو‌شده وارد می‌شوند → در آخر یک **دایره‌ی جدا (metaball split)** از پیل جوانه می‌زند با آیکن AI.
- کارت ورودی: متن تایپ‌شونده کلمه به کلمه، ساعت 14:10 ریز زیرش، «+ ChatGPT 5o» و دکمه‌ی گرد ارسال.
- کارت‌های ویجت «Switch to Monthly/Annual» با spring (overshoot ملایم) و ورود stagger، رقم «0 hours» بزرگ، سوییچ‌ها.
### ویدیو ۲ (3.4s) — جریان متن Siri-مانند
- «Working…» با اسپینر کوچک → متن پاسخ با **blur-in + fade-in خط‌به‌خط/کلمه‌به‌کلمه** (از محو و تار به واضح، بدون cursor)، سپس کارت تصویری («Iconic Watch Party Dishes») **از پایین slide-up** و نوار رنگی (سبز/آبی/قرمز) glow پایین ورودی «Ask Siri». حاشیه‌ی مسی/برنزی دور گوشی.
### ویدیو ۳ (26s، 1172×1188) — Liquid Glass tab bar + منوی «+»
- پیل شیشه‌ای شناور (۴ تب: Home/Inbox/Bell/Layers) + **دکمه‌ی دایره‌ای جدا «+»**.
- انتخاب: یک **lens/حباب شیشه‌ای** زیر آیکن می‌لغزد؛ هنگام جابه‌جایی کش می‌آید و overshoot دارد (liquid) و رنگ/وزن آیکن عوض می‌شود. لمس طولانی → حباب برجسته (scale ~1.15 با refraction).
- «+» → **چرخش ۴۵° به ×** و همزمان یک **پاپ‌اور شیشه‌ای ۴×۳ (Trim, Crop, Enhance, Text, Audio, Speed, Duplicate, Undo, Share, Save, Delete)** از گوشه‌ی دکمه با **blur→sharp و scale from-origin** باز می‌شود؛ محتوا با stagger؛ بستن عکس آن (blur شدن و جمع شدن به + ).
- هر دو لایت و دارک؛ پس‌زمینه‌ی رنگی زیر شیشه نمایان است (backdrop-filter + saturate).
### لینک‌های Pinterest (نویگیشن بار + تایمر)
- ❌ `pin.it/2RHmzetSg` و `pin.it/64juDHdiA` توسط ابزار وب مسدود است (robots_disallowed). → از کاربر اسکرین‌شات/ویدیو بخواهم یا از ویدیوهای ۱ و ۳ استفاده کنم.

### 🆕 مرجع‌های New.zip (2026-11-09) — «Pinterest» (نویگیشن/تایمر/اکشن)
(فریم‌ها: `scratchpad/frames/n1*.png n2*.png n3*.png`؛ ویدیوها: `/home/claude/new-refs/New/*/`)
- **N1 = تایمر (۲۷-۵۸، 618×1180):** اپ «Washing machine». **حلقه‌ی پیشرفت موجی** (Material-3-Expressive style): آرک ضخیم با سر گرد و **سینوسی (~۱۴ لوب)** که موج روی حلقه می‌دود؛ ارتفاع موج با پیشرفت کم می‌شود و در آخر **صاف** می‌شود، فاصله‌ی بالای حلقه بسته می‌شود (دایره‌ی کامل)، بعد حلقه+عدد fade-out می‌شود و متن فاز بعد («Starting to dry…») می‌آید، track دوباره پیدا می‌شود و آرک جدید از بالا رشد می‌کند. مرکز: **«2h 21m» بزرگ و سبک** + caption «remaining» + شمارش ثانویه («9 sec / To start drying»). پایین: **دو دکمه‌ی گرد** (pause/stop). هدر: ✕ + عنوان + دکمه‌ی power سبز + ⋮.
  → برای کاسپیر: تایمر = حلقه‌ی موجی (amplitude ∝ زمان باقی‌مانده، موج در حال حرکت)، عدد مرکزی بزرگ، دکمه‌های گرد pause/stop، پایان = صاف شدن + بسته شدن + burst نور.
- **N2 = نویگیشن/انتخاب‌گر رنگی (۲۰-۳۰، 684×1186):** اپ «Moods, Faster». ۵ **کپسول** رنگی در ردیف؛ با لمس یکی، آن **کپسول به یک کپسول بلند و درخشان مورف می‌شود** (matched geometry، spring) و بقیه به چیپ‌های کوچک کنار جمع می‌شوند؛ **glow محیطی کل صفحه رنگ انتخاب را می‌گیرد** (زرد/آبی/بنفش)، برچسب بالا cross-fade می‌شود؛ **سگمنت پایین («Current mood | Overall today») با رنگ همان انتخاب tint می‌شود**؛ یک sheet (Apple Health access) از پایین با blur/scale باز می‌شود.
  → برای کاسپیر: هر تب یک accent و glow مخصوص دارد؛ آیتم فعال به **کپسول بازشونده با برچسب** مورف می‌شود؛ glow زیر نوار رنگ تب را می‌گیرد.
- **N3 = اکشن/ساخت AI (۲۲-۱۲، 834×1198):** کارت آبی تمام‌عرض «Preparing / Generating card preview» با **کارت خط‌چین که آرام می‌لرزد/می‌چرخد** + دکمه‌ی «STOP» کوچک؛ پایان: **bloom نور شعاعی** از مرکز، محتوا cross-fade به «ALL SET» + کارت ساخته‌شده + دکمه‌ی DONE، سپس **ارتفاع sheet مورف می‌شود** به sheet بعدی (Time / How Often + FINISH).
  → برای Island/اکشن‌بار: حالت working = placeholder خط‌چین زنده + stop؛ موفقیت = bloom + مورف ارتفاع.

## 4) اصول طراحی که اعمال می‌کنم (Apple + مرجع‌ها)
- **Liquid Glass**: backdrop-filter blur(20–30px) saturate(1.6–1.8) + hairline نور (inset 0 1px 0 rgba(255,255,255,.35)) + سایه‌ی نرم؛ lens/refraction با SVG filter فقط روی دستگاه‌های قوی؛ fallback ساده در `data-perf=lite`.
- **Spring motion** (هم‌ارز SwiftUI): `response .45–.55s، dampingFraction .78–.86`. در CSS با `linear()` easing تقریب spring؛ در JS یک مفسر spring ریز (بدون وابستگی).
- **Matched geometry/morph**: دکمه→پاپ‌اور، pill→expanded island از یک origin.
- **Metaball/gooey split** برای جدا شدن حباب از پیل (SVG feGaussianBlur+feColorMatrix یا ۲ شکل + clip).
- **تایپوگرافی**: اندازه‌های Dynamic Type، وزن‌های محدود، تیتر دو‌رنگ، ارقام بزرگ + واحد کوچک، اعداد فارسی tabular.
- **رنگ**: هر صفحه یک accent؛ پایه‌ی کاسپیر = آبی #1657F5 (هویت حفظ شود)؛ mesh gradient برای پس‌زمینه‌ی هیرو (CSS radial-gradients لایه‌ای / canvas سبک).
- **Safe area، hit-target ≥ 44pt، Reduce Motion، Reduce Transparency، کنتراست AA، RTL درست** (جهت‌ها آینه‌ای؛ فلش/chevron/slide).
- **عملکرد**: فقط transform/opacity/filter متحرک؛ یک rAF؛ توقف در tab مخفی؛ `data-perf=lite` → بدون blur/anim بی‌پایان.

## 5) نقشه‌ی راه (فازها)
- [ ] **F0** تحلیل مرجع‌ها + شناخت کد + baseline ← (انجام شد: بخش ۳ و ۲)
- [x] **F1** سیستم طراحی v13: توکن‌ها (رنگ/فاصله/شعاع/سایه/spring)، mesh gradient، تایپ، مواد شیشه‌ای (روشن/تاریک)، فایل `app/v13.css` + `modules/motion13.js`
- [x] **F2** نوار ناوبری: پیل شیشه‌ای شناور RTL + lens لغزنده + metaball split + دکمه‌ی اکشن جدا + منوی ابزار پاپ‌اور + نسخه‌ی tablet/desktop (rail/sidebar) + a11y
- [x] **F3** اکشن‌بار/Island «Obsidian»: compact/expanded/split، rim مخروطی، تایمر با حلقهٔ موجی N1، ۶ deck با رنگ اختصاصی (`island13.js` + v13.css §12)
- [x] **F4** لوگوی متحرک شبیه Grok-bot (idle/breathe، listening، thinking، speaking/typing، success) بدون تغییر لوگو
- [x] **F5** کامپوزر + انیمیشن تایپ/استریم متن (blur-in کلمه‌ای)، حالت Thinking، suggestion cards
- [x] **F6** تایمر: پنل جدید با حلقهٔ موجی (در F3 ساخته شد)؛ فقط اگر کاربر مرجع Pinterest بفرستد دوباره تطبیق بده
- [ ] **F7** بازطراحی ویوها: خانه، تمرین، کاسپیر، پیشرفت، پروفایل + مودال‌ها (بدون دست‌زدن به محتوا/نام‌ها)
- [ ] **F8** QA: تست واحد ۱۰۳، sec-scan، تست مرورگر (۳۲۰×۶۴۰، ۳۹۰×۸۴۴، ۷۶۸×۱۰۲۴، ۱۴۴۰×۹۰۰، ۸۴۴×۳۹۰)، دارک/لایت، reduced-motion، lite، RTL، اسکرین‌شات‌ها، ویدیوی دمو
- [ ] **F9** تحویل: standalone html + zip + CHANGELOG v13 + این حافظه

## 6) تصمیم‌ها و پاسخ‌های کاربر (2026-11-08 ~21:15)
- **Pinterest:** کاربر «اسکرین‌شات/ویدیو می‌فرستد» (نویگیشن بار + تایمر). تا نرسیده، نویگیشن/تایمر را از ویدیوهای ۱ و ۳ و تصویر ۴ می‌سازم و **وقتی رسید دوباره تطبیق می‌دهم**.
- **لوگو:** برداریِ دقیق (کاشی + دو عدسی) در `CaspierMark.LOGO`؛ شخصیت = همان لوگو با ۱۵ حالت (فنر، نه کی‌فریم). آیکن‌های PWA با `node tools/make-icons.cjs` از همان مسیرها ساخته می‌شوند.
- **تم:** هر دو (روشن/تیره) کامل و هم‌کیفیت؛ **پیش‌فرض = تنظیم سیستم (auto)** با `prefers-color-scheme`. (باید چک کنم تنظیم theme در settings.js گزینه‌ی auto دارد؛ اگر ندارد با حداقل تغییر بدون دست‌زدن به نام‌های موجود اضافه شود.)
- **اولویت اول:** **خانه + لوگوی متحرک + کامپوزر (تایپ)**. بعد: سیستم نویگیشن/اکشن‌بار، تایمر (با مرجع Pinterest)، بقیه ویوها.
  → ترتیب اجرا شد: F1(حداقل توکن‌ها) → F4 لوگو → F5 کامپوزر/تایپ → F7a خانه → F2 نویگیشن → F3 اکشن‌بار → F6 تایمر → F7b بقیه → F8 → F9.

## 7) 🔖 نقطهٔ توقف (به‌روز نگه دار)
**آخرین به‌روزرسانی: 2026-11-11 ~15:05.** ✅ **همه‌چیز تمام و تحویل‌شده:** فازهای ۱–۴، مودال‌ها (§14)، ولکام (§15)، دکمهٔ اصلی AA (§16)، پولیش Dock (§17: پاپ فنری آیکن، glint هنگام نشستن، swell حباب هنگام فشردن) + QA نهایی (`tools/verify-all.sh` سبز: ۱۴۶ تست، sec-scan، ۲۳/۲۳ adversarial) + CHANGELOG-v13.md + zip/standalone. اگر کاربر دوباره «ادامه بده» گفت: ابتدا بپرس/ببین چه تغییر جدیدی می‌خواهد؛ کار قبلی کامل است. هر تغییر جدید: `./tools/sync.sh` → `tools/verify-all.sh` → تحویل دوباره.
- build سبز، **۱۴۵ تست** (`node --test app/tests/*.test.cjs`؛ شامل dock13 D1–D9، island13 I1–I11، views13 V1–V6، **welcome13 W1–W11**)، `node tools/sec-scan.mjs` PASS، `tools/p5t.cjs` ALL OK (۱۲۸ بررسی رفتاری ولکام)، `tools/p5c.cjs`+`p4c.py` همه ≥4.5، بدون خطای console.
- **کشف مهم (دوباره نشکن):** `data-ui="13"` روی `<html>` است نه body → هر سلکتور باید `html[data-ui="13"] body.motion-still …` باشد (تست V1/W10 نگهبان است). `html body .btn-primary{background:var(--accent) !important}` در v12 هست → هر قانون پس‌زمینهٔ دکمه باید `!important` + specificity بالاتر داشته باشد (§16، تست W11). `demoStore` (نه localStorage) کلید `coach_onboarded` را نگه می‌دارد.
- **ولکام (فاز ۵) — چه ساخته شد:**
  - `app/index.template.html`: داخل `#onboarding` یک `.onb-col` = `.onb-stage#onbStage[aria-hidden]` (aura · `#onbBack` · `#onbMark` (**بدون class cs-host** تا auto-mounter برنداردش) · `#onbFront` · `#onbLaunch` · `#onbFlash`) + `#onboardingCard` دست‌نخورده؛ اسکریپت `welcome13.js` بعد از island13.js.
  - `app/modules/welcome13.js`: لوگو از موتور (`CaspierMark.mount(host,'hero')`, `data-stage=1`) فقط وقتی overlay باز است سوار می‌شود (در lite/still/reduced: `{reduced:true}` استاتیک). ۸ شیء SVG دست‌ساز (کتاب·مداد·لامپ·فلاسک·ستاره·گونیا·کارت «۲۰»·کلاه فارغ‌التحصیلی) از **شکاف تاج** (پیکسل لوگو (224,226)؛ `clipPolygon` نیم‌صفحهٔ بالای خط برش) با پرتاب بالستیک (apex ≈ .25–.36·S، `v0 = S·√(2G·h)`، G=3.5) بیرون می‌پرند، بعد فنر underdamped (K=44, C=7.2) به مدار بیضوی عمق‌دار (RINGS: rx×Sx، ry/dy×S؛ z=sin → جلو/پشت سر، بزرگ‌تر/روشن‌تر) می‌نشینند. زمان‌بندی: think (انتظار) تا T0=1.05s → پرتاب هر ۰.۱۷s (اولی `pulse(.6)`، بقیه `nudge(1.3)` تا طوفان ripple نشود) → `solve` («آها»، یک ripple) → ۱.۵s بعد idle. تا وقتی شیء به slot نرسیده در لایهٔ front می‌ماند (پشتِ سر رفتنش pop نمی‌زند). لمس شیء = juggle؛ لمس سر = pulse + پرتاب؛ فوکوس/تایپ نام = listen/type + چرخش سریع‌تر؛ هر تغییر مرحله = موج؛ **آخرین «شروع کنیم» / «رد کردن راهنما» با listener فاز capture روی overlay گرفته می‌شود → همهٔ اشیاء به ذهن برمی‌گردند + flare → سپس همان دکمه دوباره click می‌شود (flag `pass`)**؛ tap دوم در حین farewell بلافاصله تمام می‌کند (فقط یک بار finish). بازگشایی مجدد (replay) صحنهٔ تازه می‌سازد (race teardown رفع شد). هوک تست: `CaspierMark.welcome13` (توابع خالص).
  - `app/v13.css` §15: overlay aurora (روشن: ملایم؛ تاریک: شب) + blur، کارت شیشهٔ near-opaque، آیکن مرحله کوچک، دکمه pill + shine، dots فعال کشیده با گرادیان، ورود staggered با `backwards` (روی هر re-render کارت دوباره پخش می‌شود)، aura تنفسی با parallax (`--px/--py`)، لندسکیپ کوتاه (صحنه کنار کارت، `.onb-col{height:100%}`)، تبلت/دسکتاپ صحنهٔ بزرگ‌تر، fallbackهای lite/motion-still/reduced-motion/reduced-transparency. §16: یک قانون واحد برای `.btn-primary:not(:disabled)` (گرادیان accent→violet؛ تاریک: دو stop تیره‌تر تا سفید ≥5.1:1)؛ skip و placeholder هم ≥4.5.
  - ابزارها: `tools/p5t.cjs` (رفتار قطعی با rAF دستی `__adv`: انتظار/پرتاب/aha/idle، tap، listen/type، موج، farewell، skip، replay، still/lite/reduced، ۹ اندازهٔ صفحه × ۲ تم)، `tools/p5c.cjs` (کنتراست)؛ اسکریپت‌های اسکرچ: `scratchpad/w5clock.cjs` (فریم‌های دقیق زمانی)، `w5full.cjs`، `sheet.py`.
- باقی‌مانده کوچک (اختیاری): `li` bullet قبل از متن در reveal؛ حداقل زمان «در حال فکر کردن»؛ نشانگر «تایمر در حال اجراست» روی دکمهٔ + دوک؛ **اشاره به کاربر در تحویل: `tests/refined.spec.js:108` قدیمی است (از baseline fail).**

**گام بعدی:** فقط اگر کاربر تغییر/اصلاحی خواست. چک‌لیست هر تغییر: CSS فقط در `app/v13.css` با scope `html[data-ui="13"]`؛ هیچ متن/نام/گزینه‌ای عوض نشود؛ تست‌ها (`node --test app/tests/*.test.cjs`)، `node tools/sec-scan.mjs`، `tools/p2t|p3t|p4t|p5t.cjs`، `tools/verify-all.sh`؛ سپس standalone/zip/CHANGELOG جدید.

## 8) لاگ کار
- 2026-11-08 20:59 دریافت درخواست + ۶ تصویر + ۳ ویدیو + zip + html.
- 21:00–21:10 باز کردن zip، فریم‌های ویدیو، اسکرین‌شات اپ فعلی، baseline build/test (103 pass)، Pinterest مسدود.
- 21:15 پاسخ سؤال‌های کاربر. ~21:20–22:00 ارتقای موتور لوگو + v13.css (ناتمام، محدودیت خورد).
- 2026-11-09 06:31 کاربر برگشت + New.zip (۳ ویدیو). 06:35–07:10 تحلیل ویدیوها، motion13.js، wiring، تست، رفع باگ‌ها (race در reveal، pseudo-element conflict، sec-scan) → فاز ۱ کامل.
- 2026-11-09 14:52 کاربر برگشت (پیام «ادامه بده»). 14:55–22:40 فاز ۲: خواندن glass.js/perf-governor/island/refined، طراحی Capsule Dock، dock13.js + v13.css §11 + template، کنتراست AA، ریل/تبلت/لندسکیپ، ۹ تست واحد، QA رفتاری (p2t ALL OK)، overflow ۹ عرض، adversarial 23/23 → فاز ۲ کامل. کشف: spec قدیمی refined.spec.js:108 از baseline ناسازگار با v12.4 است.
- 2026-11-10 06:37 کاربر برگشت (همان پیام «ادامه بده»). 06:40–07:30 فاز ۳: رفع باگ‌های Island (fill-mode both، specificity دکمه‌ها، shimmer clipped، حلقهٔ موجی نرم‌تر، چیدمان گرید پنل تایمر، رنگ deckها، رقم‌های بدون چشمک)، تست‌های I1–I11، QA رفتاری p3t (ALL OK)، تم تاریک/۳۲۰/دسکتاپ/حباب split بررسی شد → فاز ۳ کامل.
- 2026-11-10 14:50 کاربر برگشت + درخواست صریح: تسلط روی Liquid Glass/انیمیشن نوار ناوبری، روانشناسی حس، و **ولکام با لوگوی کاسپیر که کتاب و مداد از آن بیرون می‌آید**. فاز ۴ (§13 ویوها، §14 مودال‌ها) قبلاً تمام شده بود (کشف data-ui روی html، تست‌های V1–V6، p4c/p4t).
- 2026-11-11 06:27 کاربر برگشت («ادامه بده»). ۰۶:۳۰–۰۸:۳۰ ولکام: welcome13.js + قالب + §15 + §16، رفع باگ‌ها (واحد سرعت پرتاب، طوفان ripple، pop پشت سر، race بازگشایی، double-finish، حلقهٔ rAF هنگام خاموش‌شدن motion، mount استاتیک در حالت آرام)، تست W1–W11 + p5t (۱۲۸ بررسی) + کنتراست؛ کشف: قانون v12 `.btn-primary !important` گرادیان‌های قبلی §14 را بی‌اثر کرده بود → §16.
- 2026-11-11 ~14:50–15:05 پولیش Dock (§17 + تست D10)، QA نهایی کامل، CHANGELOG-v13.md، بستهٔ تحویل (`caspier-v13-standalone.html`، `caspier-v13-source.zip`، CHANGELOG، این حافظه) با SendUserFile.

## 9) لایهٔ آنلاین (حساب + ربات تلگرام + سرور) — به‌روز: 2026-11-17
> پروژهٔ قبلی دیگر وجود ندارد؛ نام و لوگوی قبلی از همه‌جا پاک شده و همه‌چیز زیر نام **کاسپیر** با لوگوی جدید است (بیلد سایت اگر ردی از هویت قبلی ببیند متوقف می‌شود). هسته‌ی کاسپیر (منطق یادگیری، گزینه‌ها، متن‌ها) دست‌نخورده ماند.

**کد سرور در `/home/claude/caspier-server/`** (کنار `caspier-src`): Cloudflare Pages «advanced mode» (`_worker.js` یک‌فایل) + Supabase PostgreSQL (RPC `SECURITY DEFINER`، RLS روشن بدون policy). ساخت: `node tools/build-site.mjs` ← پوشهٔ `dist/` (همان که آپلود می‌شود). SQL: `db/001`, `db/002`, و تولیدشده `db/ALL.sql` (`node tools/build-sql.mjs`). مستندات: `docs/START-HERE-fa.html` (راهنمای ساده)، `docs/ARCHITECTURE-SECURITY.md`، `docs/ENV-TEMPLATE.txt` (فقط نام متغیرها)، `docs/secret-maker.html`.

**درب‌های ورود** (یک حساب برای هر آدم): پیامک (Kavenegar/mock)، **ورود با تلگرام** (تطبیق عدد: صفحه عدد ۲رقمی نشان می‌دهد، ربات ۴ عدد؛ یک اشتباه = شکست؛ اولین‌بار با `request_contact`)، **مینی‌اپ** (initData با HMAC، ورود خودکار از `#tgWebAppData`). شمارهٔ تلفن فقط HMAC+ماسک. نشست: کوکی `__Host-sid` HttpOnly + CSRF.
**لیست انتظار:** `users.status` pending|approved|rejected|suspended؛ `ACCESS_MODE` open|waitlist(پیش‌فرض)|closed (قابل‌تغییر زنده از ربات). مدیر = شناسهٔ عددی تلگرام در `ADMIN_TG_IDS`؛ پنل مدیریت فقط داخل ربات (`/admin`)، فقط ماسک شماره می‌بیند. ثبت‌نام جدید برای مدیران اعلان می‌دهد.
**ربات:** /start /menu /progress /tasks /plan /goal /exam /chat /account /app /help /whoami /forget /add /admin؛ مشاور AI با لحن مشاوره‌ای؛ اقدام‌ها فقط با تأیید دکمه‌ای (`<<ACTION …>>` + whitelist)؛ تغییر شماره از منوی حساب.
**پنل (همگام‌سازی کاسپیر ⇄ ربات):** `app/modules/panel-sync.js` (فقط در ساخت آنلاین): تسک‌ها/هدف روزانه (۱۰..۱۸۰)/تاریخ آزمون؛ هر مورد جدیدترین ویرایش برنده؛ یادداشت دستگاه در کلید `panel-meta` (در KEYS هر دو فایل security.js و src/bridgeHost.js)؛ تاریخ آزمونِ seed هرگز ارسال نمی‌شود؛ حساب دیگر روی همان دستگاه تسک‌های قبلی را به ارث نمی‌برد (`owner` از `/api/panel`).
**کلاینت:** `app/modules/account.js` (انتخاب ورود، صفحهٔ تلگرام، کارت لیست انتظار/تأییدشده/`tgunlinked`، هم‌رنگ‌کردن نوار تلگرام با پس‌زمینهٔ کاسپیر)، `app/account.css`، `agent.js` (کد PENDING).

**تست‌ها (آخرین اجرا 2026-11-17 همه سبز):** کلاینت `node --test app/tests/*.test.cjs` = 180؛ سرور `tests/run.sh tests/db.test.mjs tests/worker.test.mjs tests/unit.test.mjs tests/telegram.test.mjs` = 80 (PG16 واقعی + تلگرام ساختگی)؛ سرتاسری `tests/run.sh tests/e2e.test.mjs tests/e2e-telegram.test.mjs` = 17 (Chromium واقعی)؛ `tests/check-all-sql.sh`؛ `node tools/sec-scan.mjs` (اگر مبدأ/کلید جدید بازبینی شد: `--update-baselines`)؛ `node tools/motion-lint.cjs --strict`. PG محلی: `tools/pg-local.sh start`.
**هنوز واقعی امتحان نشده:** تلگرام واقعی، Cloudflare، Supabase، Kavenegar، Gemini (فقط با شبیه‌ساز مستندات‌شان). اپ‌های بومی ساخته نشده. هیچ دیپلوی/پیامک/پرداختی انجام نشده.
**ریسک‌های شناخته‌شده:** فیلترینگ تلگرام/pages.dev در ایران (مینی‌اپ از پروکسی MTProto عبور نمی‌کند ← دامنهٔ اختصاصی)؛ مینی‌اپ در تلگرام وب عمداً بسته (`frame-ancestors 'none'`)؛ Pages کرون ندارد (یادآوری ممکن نیست؛ پاکسازی با ترافیک انجام می‌شود)؛ APP_SECRET را نباید عوض کرد (همهٔ حساب‌ها یتیم می‌شوند)؛ Supabase رایگان پشتیبان ندارد و بعد ۷ روز بی‌استفاده متوقف می‌شود؛ Turnstile هنوز اضافه نشده (پیشنهاد قبل از عمومی‌شدن).
**گام بعدی (فقط با درخواست کاربر):** اولین راه‌اندازی واقعی با راهنمای `START-HERE-fa`؛ بعد دامنهٔ اختصاصی، Turnstile، اپ‌های بومی.

## 10) لاگ — لایهٔ آنلاین
- 2026-11-14 تا 16: طراحی/ساخت سرور، SQL، ورود پیامکی، لیست انتظار، ربات تلگرام، مشاور، پنل، مدیریت (۸۰ تست سرور).
- 2026-11-16 تا 17: کلاینت (انتخاب ورود، صفحهٔ عدد، کارت‌ها، مینی‌اپ، `panel-sync.js` + ۱۰ تست)، وضعیت مؤثر در حالت open، بازهٔ هدف ۱۰..۱۸۰، حذف «حذف تاریخ آزمون» از ربات، تغییر شماره در ربات، پاکسازی فرصت‌طلبانهٔ سرور، `ALL.sql` + `check-all-sql.sh`، آزمون سرتاسری تلگرام (۵ تست)، راهنمای فارسی، مستندات فنی، بستهٔ تحویل.
