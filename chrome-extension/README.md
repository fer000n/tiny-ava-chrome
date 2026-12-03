# آوا — افزونه‌ی کروم متن به گفتار فارسی

متن فارسی را در هر صفحه‌ای انتخاب کنید، آیکون بلندگو با fade ظاهر می‌شود؛ با کلیک، متن **جمله‌به‌جمله** و **کاملاً آفلاین** (مدل `tiny-ava` + `persian-g2p-tiny` روی ONNX Runtime Web) خوانده می‌شود.

## نصب (حالت توسعه)

```bash
python chrome-extension/setup_assets.py      # کپی مدل‌ها از demo/assets + دانلود onnxruntime-web + موتور Cilla Mini
```

موتور اختیاری **Cilla Mini** (گوینده‌های `voice1` زن، `voice2` مرد، `parisa`) به‌طور پیش‌فرض از `../../cilla-mini/space` کپی می‌شود (مسیر دیگر: `--cilla PATH`، بدون آن: `--no-cilla`). اگر نباشد، این صداها در popup نمایش داده نمی‌شوند. مجوز مدل Cilla Mini `CC-BY-NC-4.0` (غیرتجاری) است.

سپس `chrome://extensions` ← **Developer mode** ← **Load unpacked** ← پوشه‌ی `chrome-extension`.
برای بسته‌ی Web Store: `python chrome-extension/setup_assets.py --zip` ← `chrome-extension/dist/tiny-ava-chrome.zip`.

## امکانات
- آیکون شناور fade-in هنگام انتخاب متن (در صفحه، `textarea` و `input` و iframeها)
- پلیر کوچک شناور: مکث/ادامه، جمله‌ی قبل/بعد، توقف، نمایش جمله‌ی در حال خواندن
- **۸ صدا در دو موتور** با پیش‌نمایش:
  - tiny-ava (۳۰ MB، سبک): طبیعی، خبری، داستانی، پرانرژی، سریع ۲×
  - Cilla Mini (۱۲۹ MB، طبیعی‌تر، چندرشته‌ای): زن، مرد، پریسا — فقط هنگام اولین استفاده بارگذاری می‌شود
- تنظیم دستی سرعت، زیر و بمی، حالت‌مندی، مکث و بلندی (در Cilla سرعت/زیر و بمی با WSOLA در `dsp.js` و حالت‌مندی با temperature اعمال می‌شود)
- منوی راست‌کلیک: «خواندن با آوا» و «خواندن متن اصلی صفحه»
- میانبرها: `Alt+Shift+A` خواندن انتخاب (بدون انتخاب: مکث/ادامه)، `Alt+Shift+X` توقف
- نرمال‌ساز فارسی: اعداد، ساعت، درصد، تاریخ، جداکننده‌ی هزارگان، حذف لینک و ارجاع‌های `[1]`، کلمات رایج انگلیسی
- دیکشنری تلفظ شخصی
- فونت وزیر (Vazirmatn، مجوز OFL در `fonts/OFL.txt`) داخل افزونه است؛ در ویجت صفحه با FontFace API و نام خصوصی `AvaVazirmatn` بارگذاری می‌شود تا فونت‌های خود سایت دست نخورند و CSP سایت مانعش نشود

## معماری

```
content.js ──► background.js (service worker) ──► offscreen.html/offscreen.js ──► engine-worker.js   (tiny-ava: G2P + TTS روی ONNX wasm)
 آیکون + پلیر      رله‌ی پیام، منو، میانبر           کنترل خط لوله + پخش Web Audio  └► cilla-engine.js   (Cilla Mini: phonon-tts wasm، ۳ رشته)
```

صفحه‌های افزونه با COOP/COEP (در `manifest.json`) cross-origin isolated هستند تا Cilla بتواند چندرشته‌ای اجرا شود.

**خط لوله‌ی جمله‌به‌جمله با یک جمله پیش‌ساخت:** جمله‌ی ۱ ساخته و پخش می‌شود؛ *هم‌زمان با شروع پخش* آن، فقط جمله‌ی ۲ ساخته می‌شود و همین‌طور ادامه. با توقف یا پرش، کار در حال انجام لغو می‌شود (حتی وسط رمزگشایی G2P)، پس هیچ محاسبه‌ای برای متنی که شنیده نمی‌شود هدر نمی‌رود. اگر جمله‌ی اول طولانی باشد، در اولین ویرگول شکسته می‌شود تا صدا زودتر شروع شود. موتور بعد از ۵ دقیقه بیکاری بسته می‌شود تا حافظه آزاد شود.

### افزودن گوینده‌ی جدید
- tiny-ava: فایل ONNX را در `models/` بگذارید و یک ردیف با `engine: "ava"` به `voices.js` اضافه کنید.
- Cilla Mini: فایل `<name>.safetensors` را در `cilla/model/voices/` بگذارید و یک ردیف با `engine: "cilla", speaker: "<name>"` اضافه کنید.

## تست

```bash
node --test chrome-extension/tests/text.test.js chrome-extension/tests/dsp.test.js
```
