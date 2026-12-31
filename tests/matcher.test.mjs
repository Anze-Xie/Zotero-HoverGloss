import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const matcher = require("../addon/chrome/content/matcher.js");
const storageHelpers = require("../addon/chrome/content/storage.js");

test("normalizeTermText cleans PDF hyphen wraps while keeping compound prefixes", () => {
  assert.equal(matcher.normalizeTermText("trans-\nformer"), "transformer");
  assert.equal(matcher.normalizeTermText("self-\nattention"), "self-attention");
  assert.equal(
    matcher.normalizeTermText("  control   inputs \n "),
    "control inputs"
  );
});

test("isMeaningfulTranslation filters loading placeholders and untranslated echoes", () => {
  assert.equal(matcher.isMeaningfulTranslation("Loading...", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("翻译中...", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("everting", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("外翻式", "Everting"), true);
  assert.equal(matcher.isMeaningfulTranslation("控制输入。", "control inputs"), true);
});

test("buildPdfTextStream joins split PDF.js spans and maps offsets accurately", () => {
  const segments = [
    { text: "Ever", sameLine: true, visualGap: 0 },
    { text: "ting", sameLine: true, visualGap: 0.4 },
    { text: "vine", sameLine: true, visualGap: 4.5 },
    { text: "robots", sameLine: true, visualGap: 4.2 },
    { text: "use trans-", sameLine: true, visualGap: 4.1 },
    { text: "formers", sameLine: false, visualGap: 0 },
  ];

  const { text, charMap } = matcher.buildPdfTextStream(segments);
  assert.equal(text, "Everting vine robots use transformers");

  const idx = text.indexOf("Everting");
  const range = matcher.resolveStreamRange(charMap, idx, idx + "Everting".length);
  assert.deepEqual(range, {
    startSegIndex: 0,
    startOffset: 0,
    endSegIndex: 1,
    endOffset: 4,
  });

  const tfIdx = text.indexOf("transformers");
  const tfRange = matcher.resolveStreamRange(
    charMap,
    tfIdx,
    tfIdx + "transformers".length
  );
  assert.deepEqual(tfRange, {
    startSegIndex: 4,
    startOffset: 4,
    endSegIndex: 5,
    endOffset: 7,
  });
});

test("findPageTermMatches matches all occurrences across PDF with longest-match and word-boundary safety", () => {
  const pageText =
    "Everting soft growing vine robots use air pouches. Everting allows multi-head control inputs and network control.";
  const entries = [
    { key: "everting", term: "Everting", translation: "外翻式", source: "saved" },
    { key: "everting", term: "Everting", translation: "旧批注", source: "annotation" },
    { key: "control", term: "control", translation: "控制", source: "saved" },
    {
      key: "control inputs",
      term: "control inputs",
      translation: "控制输入",
      source: "saved",
    },
    { key: "net", term: "net", translation: "不应误匹配 network", source: "saved" },
    { key: "head", term: "head", translation: "不应误匹配 multi-head", source: "saved" },
  ];

  const matches = matcher.findPageTermMatches(pageText, entries);
  assert.deepEqual(
    matches.map((m) => ({
      text: pageText.slice(m.start, m.end),
      zh: m.translation,
    })),
    [
      { text: "Everting", zh: "外翻式" },
      { text: "Everting", zh: "外翻式" },
      { text: "control inputs", zh: "控制输入" },
      { text: "control", zh: "控制" },
    ]
  );
});

test("matchPdfTextContentItems projects getTextContent() items into exact page percentage rects", () => {
  const items = [
    {
      str: "Abstract—Everting, soft growing vine robots.",
      transform: [10, 0, 0, 10, 60, 700],
      width: 220,
      height: 10,
    },
    {
      str: "This is achieved by a new steering method.",
      transform: [10, 0, 0, 10, 60, 680],
      width: 210,
      height: 10,
    },
  ];
  const viewport = {
    width: 600,
    height: 800,
    viewBox: [0, 0, 600, 800],
    convertToViewportRectangle: ([x1, y1, x2, y2]) => [
      x1,
      800 - y1,
      x2,
      800 - y2,
    ],
  };
  const entries = [
    { key: "everting", term: "Everting", translation: "外翻式", source: "saved" },
    {
      key: "this is achieved by",
      term: "This is achieved by",
      translation: "这是通过实现的",
      source: "saved",
    },
  ];

  const results = matcher.matchPdfTextContentItems(items, viewport, entries);
  assert.equal(results.length, 2);
  assert.equal(results[0].term, "Everting");
  assert.equal(results[0].translation, "外翻式");
  assert.ok(results[0].pctRects[0].xPct > 10 && results[0].pctRects[0].xPct < 30);
  assert.ok(results[0].pctRects[0].yPct > 10 && results[0].pctRects[0].yPct < 15);
  assert.equal(results[1].term, "This is achieved by");
  assert.ok(results[1].pctRects[0].wPct > 10);
});

test("cleanTranslationText automatically strips trailing periods while keeping ellipses and abbreviations", () => {
  assert.equal(
    matcher.cleanTranslationText("导航具有挑战性的地形。"),
    "导航具有挑战性的地形"
  );
  assert.equal(matcher.cleanTranslationText("这是通过实现的。 "), "这是通过实现的");
  assert.equal(matcher.cleanTranslationText("控制输入．"), "控制输入");
  assert.equal(matcher.cleanTranslationText("柔性生长."), "柔性生长");
  assert.equal(matcher.cleanTranslationText("柔性生长"), "柔性生长");
  assert.equal(matcher.cleanTranslationText("软体机器人..."), "软体机器人...");
  assert.equal(matcher.cleanTranslationText("例如 e.g."), "例如 e.g.");
});

test("matchPdfChars produces 0px-exact rects from per-character PDF boxes including ligatures and line wraps", () => {
  const viewport = {
    width: 600,
    height: 800,
    convertToViewportRectangle: ([x1, y1, x2, y2]) => [
      x1,
      800 - y1,
      x2,
      800 - y2,
    ],
  };

  // Build exact character boxes for: "soft growing" (x: 120..180, y: 700..710) and "ﬁction" (ligature)
  const chars = [
    { text: "s", rect: [120, 700, 124, 710] },
    { text: "o", rect: [124, 700, 129, 710] },
    { text: "f", rect: [129, 700, 132, 710] },
    { text: "t", rect: [132, 700, 135, 710], spaceAfter: true },
    // Justified wide gap between "soft" and "growing" (135 -> 141)
    { text: "g", rect: [141, 698, 146, 710] },
    { text: "r", rect: [146, 700, 150, 710] },
    { text: "o", rect: [150, 700, 155, 710] },
    { text: "w", rect: [155, 700, 163, 710] },
    { text: "i", rect: [163, 700, 166, 710] },
    { text: "n", rect: [166, 700, 172, 710] },
    { text: "g", rect: [172, 698, 180, 710], lineBreakAfter: true },
    // Second line with ligature \uFB01 ("fi") in "benefit"
    { text: "b", rect: [120, 680, 126, 690] },
    { text: "e", rect: [126, 680, 131, 690] },
    { text: "n", rect: [131, 680, 137, 690] },
    { text: "e", rect: [137, 680, 142, 690] },
    { text: "\uFB01", rect: [142, 680, 148, 690] },
    { text: "t", rect: [148, 680, 152, 690] },
  ];

  const entries = [
    { key: "soft growing", term: "soft growing", translation: "柔性生长", source: "saved" },
    { key: "benefit", term: "benefit", translation: "受益", source: "saved" },
  ];

  const results = matcher.matchPdfChars(chars, viewport, entries);
  assert.equal(results.length, 2);

  // "soft growing" must align to exact x=120..180 (20%..30% of width 600)
  assert.equal(results[0].term, "soft growing");
  assert.equal(results[0].pctRects.length, 1);
  assert.ok(Math.abs(results[0].pctRects[0].xPct - 20) < 1e-6);
  assert.ok(Math.abs(results[0].pctRects[0].wPct - 10) < 1e-6);

  // "benefit" with ligature \uFB01 must align to exact x=120..152 (20%..25.333%)
  assert.equal(results[1].term, "benefit");
  assert.ok(Math.abs(results[1].pctRects[0].xPct - 20) < 1e-6);
  assert.ok(Math.abs(results[1].pctRects[0].wPct - (32 / 600) * 100) < 1e-6);
});

test("isMeaningfulTranslation rejects extended loading/pending states while waiting", () => {
  assert.equal(matcher.isMeaningfulTranslation("正在翻译...", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("Waiting...", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("请稍等", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("...", "Everting"), false);
  assert.equal(matcher.isMeaningfulTranslation("外翻。", "Everting"), true);
});

test("matchPdfTextContentItems aligns unmerged per-word items (disableCombineTextItems) with 0px drift", () => {
  const items = [
    { str: "Everting,", transform: [10, 0, 0, 10, 80, 700], width: 42, height: 10 },
    // Justified gap (122 -> 127)
    { str: "soft", transform: [10, 0, 0, 10, 127, 700], width: 18, height: 10 },
    // Justified gap (145 -> 150)
    { str: "growing", transform: [10, 0, 0, 10, 150, 700], width: 38, height: 10 },
    { str: "vine", transform: [10, 0, 0, 10, 193, 700], width: 20, height: 10 },
  ];
  const viewport = {
    width: 600,
    height: 800,
    convertToViewportRectangle: ([x1, y1, x2, y2]) => [
      x1,
      800 - y1,
      x2,
      800 - y2,
    ],
  };
  const entries = [
    { key: "soft growing", term: "soft growing", translation: "柔性生长", source: "saved" },
  ];

  const results = matcher.matchPdfTextContentItems(items, viewport, entries);
  assert.equal(results.length, 1);
  assert.equal(results[0].pctRects.length, 1);
  // Must span exact x=127..188 (left of "soft" to right of "growing")
  assert.ok(Math.abs(results[0].pctRects[0].xPct - (127 / 600) * 100) < 1e-6);
  assert.ok(Math.abs(results[0].pctRects[0].wPct - (61 / 600) * 100) < 1e-6);
});

test("per-paper Zotero Child Note HTML round-trips cleanly even after ProseMirror strips data attributes", () => {
  const terms = {
    everting: { term: "Everting", translation: "外翻", updatedAt: 1700000001000 },
    "soft growing": {
      term: "soft growing",
      translation: "柔性生长 & 延展 <v1>",
      updatedAt: 1700000002000,
    },
  };
  const html = storageHelpers.serializeGlossNoteHtml(terms, "ATTACH01");
  assert.equal(storageHelpers.isHoverGlossNoteHtml(html, "ATTACH01"), true);
  assert.equal(storageHelpers.isHoverGlossNoteHtml(html, "OTHERKEY"), false);

  // Round-trip directly
  const parsed = storageHelpers.parseGlossNoteHtml(html, matcher);
  assert.equal(parsed["everting"].translation, "外翻");
  assert.equal(parsed["soft growing"].translation, "柔性生长 & 延展 <v1>");

  // Simulate Zotero ProseMirror Note Editor stripping all data-* attributes after manual edit
  const strippedHtml = html
    .replace(/\s+data-[a-z-]+="[^"]*"/gi, "")
    .replace("外翻", "外翻式。");
  assert.equal(storageHelpers.isHoverGlossNoteHtml(strippedHtml, "ATTACH01"), true);
  const parsedEdited = storageHelpers.parseGlossNoteHtml(strippedHtml, matcher);
  assert.equal(parsedEdited["everting"].translation, "外翻式");
  assert.equal(parsedEdited["soft growing"].term, "soft growing");
});
