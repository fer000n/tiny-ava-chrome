// Run: node --test chrome-extension/tests/text.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const T = require("../text.js");

test("integers, thousands separators and Persian digits", () => {
  assert.equal(T.intToPersian(0), "صفر");
  assert.equal(T.intToPersian(1000), "هزار");
  assert.equal(T.intToPersian(2025), "دو هزار و بیست و پنج");
  assert.equal(T.convertNumbers("۱۵ کتاب"), "پانزده کتاب");
  assert.equal(T.convertNumbers("1,250,000 تومان"), "یک میلیون و دویست و پنجاه هزار تومان");
});

test("time, percent, decimal, date", () => {
  assert.equal(T.convertNumbers("ساعت ۱۴:۳۰"), "ساعت چهارده و سی دقیقه");
  assert.equal(T.convertNumbers("۸۵٪"), "هشتاد و پنج درصد");
  assert.equal(T.convertNumbers("3.5"), "سه ممیز پنج");
  assert.equal(T.convertNumbers("1403/05/12"), "دوازده پنج هزار و چهارصد و سه");
});

test("normalize maps Arabic letters, drops URLs and citation marks", () => {
  const out = T.normalize("كتاب علي را ببين https://example.com/x [12]");
  assert.equal(out, "کتاب علی را ببین");
});

test("dictionary is applied on whole words, longest first", () => {
  const d = { GitHub: "گیت‌هاب", Git: "گیت" };
  assert.equal(T.applyDictionary("GitHub و Git", d), "گیت‌هاب و گیت");
});

test("splitSentences splits on terminal marks and paragraphs", () => {
  const s = T.splitSentences("سلام. حال شما چطور است؟ خوبم!\n\nتیتر بدون نقطه\n\nپاراگراف دوم.");
  assert.deepEqual(s, ["سلام.", "حال شما چطور است؟", "خوبم!", "تیتر بدون نقطه", "پاراگراف دوم."]);
});

test("decimals are not split as sentences", () => {
  assert.deepEqual(T.splitSentences("قیمت 3.5 دلار است. تمام."), ["قیمت 3.5 دلار است.", "تمام."]);
});

test("long sentences are cut under maxChars; first unit is shortened for fast start", () => {
  const long = Array.from({ length: 60 }, (_, i) => "کلمه" + i).join(" ");
  for (const s of T.splitSentences(long, 180)) assert.ok(s.length <= 180, s.length);
  const first = "این یک جمله‌ی نسبتاً طولانی است که برای شروع سریع، در اولین ویرگول شکسته می‌شود تا صدا زودتر پخش شود.";
  const out = T.splitSentences(first, 180, 40);
  assert.equal(out[0], "این یک جمله‌ی نسبتاً طولانی است که برای شروع سریع،");
  assert.equal(out.length, 2);
});

test("stripNoise removes emoji, :shortcodes:, @handles and keeps paragraphs", () => {
  const raw = ":red_circle: ثبت‌نام ۱۷۰ شرکت\n\n:black_small_square: معاون وزیر خبر داد.\n\n▪️ شرکت‌ها 🔴 موظف‌اند.\n\n✅ @Khodro_Khabar #خودرو";
  const clean = T.stripNoise(raw);
  assert.doesNotMatch(clean, /[:@▪🔴✅]|black_small/);
  assert.deepEqual(T.splitSentences(clean), ["ثبت‌نام ۱۷۰ شرکت", "معاون وزیر خبر داد.", "شرکت‌ها موظف‌اند.", "خودرو"]);
});

test("stripNoise keeps clock times and Persian punctuation", () => {
  assert.equal(T.stripNoise("ساعت ۱۴:۳۰ است: بله؟").trim(), "ساعت ۱۴:۳۰ است: بله؟");
});
