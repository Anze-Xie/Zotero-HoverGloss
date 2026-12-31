/* global globalThis */
(function (root) {
  "use strict";

  const WORD_CHAR_RE = /[A-Za-z0-9_]/;

  const HYPHEN_KEEP_PREFIXES = new Set([
    "self",
    "multi",
    "cross",
    "pre",
    "post",
    "non",
    "semi",
    "sub",
    "co",
    "re",
    "inter",
    "intra",
    "meta",
    "auto",
    "fine",
    "high",
    "low",
    "long",
    "short",
    "large",
    "small",
    "real",
    "well",
    "full",
    "half",
    "two",
    "three",
    "one",
    "zero",
    "few",
    "end",
    "step",
    "task",
    "time",
    "open",
    "closed",
    "state",
    "soft",
    "hard",
    "tip",
    "air",
  ]);

  const LOADING_TEXT_PATTERNS = [
    /^loading[.…\s]*$/i,
    /^translating[.…\s]*$/i,
    /^waiting[.…\s]*$/i,
    /^fetching[.…\s]*$/i,
    /^pending[.…\s]*$/i,
    /^(?:正在)?(?:翻译|加载|查询|请求)中?[.。…\s]*$/,
    /^请稍[候等][.。…\s]*$/,
    /^[\s.。…·•\-–—_~]+$/,
  ];

  // Accurate Times/Serif proportional glyph widths (AFM units / 1000) for fallback slicing
  const PROPORTIONAL_CHAR_WIDTHS = {
    " ": 250,
    "!": 333,
    '"': 408,
    "#": 500,
    "$": 500,
    "%": 833,
    "&": 778,
    "'": 180,
    "(": 333,
    ")": 333,
    "*": 500,
    "+": 564,
    ",": 250,
    "-": 333,
    ".": 250,
    "/": 278,
    "0": 500,
    "1": 500,
    "2": 500,
    "3": 500,
    "4": 500,
    "5": 500,
    "6": 500,
    "7": 500,
    "8": 500,
    "9": 500,
    ":": 278,
    ";": 278,
    "<": 564,
    "=": 564,
    ">": 564,
    "?": 444,
    "@": 921,
    A: 722,
    B: 667,
    C: 667,
    D: 722,
    E: 611,
    F: 556,
    G: 722,
    H: 722,
    I: 333,
    J: 389,
    K: 722,
    L: 611,
    M: 889,
    N: 722,
    O: 722,
    P: 556,
    Q: 722,
    R: 667,
    S: 556,
    T: 611,
    U: 722,
    V: 722,
    W: 944,
    X: 722,
    Y: 722,
    Z: 611,
    "[": 333,
    "\\": 278,
    "]": 333,
    "^": 469,
    _: 500,
    "`": 333,
    a: 444,
    b: 500,
    c: 444,
    d: 500,
    e: 444,
    f: 333,
    g: 500,
    h: 500,
    i: 278,
    j: 278,
    k: 500,
    l: 278,
    m: 778,
    n: 500,
    o: 500,
    p: 500,
    q: 500,
    r: 333,
    s: 389,
    t: 278,
    u: 500,
    v: 500,
    w: 722,
    x: 500,
    y: 500,
    z: 444,
    "{": 480,
    "|": 200,
    "}": 480,
    "~": 541,
    "\u2013": 500, // en-dash
    "\u2014": 1000, // em-dash
    "\u2018": 333,
    "\u2019": 333,
    "\u201c": 444,
    "\u201d": 444,
  };

  function expandLigatures(str) {
    if (typeof str !== "string" || !str) return "";
    return str
      .replace(/\uFB00/g, "ff")
      .replace(/\uFB01/g, "fi")
      .replace(/\uFB02/g, "fl")
      .replace(/\uFB03/g, "ffi")
      .replace(/\uFB04/g, "ffl")
      .replace(/\uFB05/g, "st")
      .replace(/\uFB06/g, "st");
  }

  /**
   * Cleans a translation string (e.g. from Translate for Zotero):
   * trims whitespace and automatically strips trailing sentence-ending periods ("。" / ".").
   */
  function cleanTranslationText(raw) {
    if (typeof raw !== "string") return "";
    let text = raw.replace(/\s+/g, " ").trim();
    if (!text) return "";
    // Always strip trailing Chinese/fullwidth periods (Translate for Zotero adds "。")
    text = text.replace(/[。．｡]+\s*$/, "").trim();
    // Strip a single trailing ASCII period unless it is an ellipsis ("..") or common abbreviation
    if (
      /(?:^|[^.])\.$/.test(text) &&
      !/\b(?:e\.g|i\.e|etc|vs|al|fig|eq|no|dr|prof)\.$/i.test(text)
    ) {
      text = text.slice(0, -1).trim();
    }
    return text;
  }

  /**
   * Normalizes English text copied or selected from a PDF:
   * joins line-break hyphens and collapses whitespace.
   */
  function normalizeTermText(raw) {
    if (typeof raw !== "string") return "";
    let text = expandLigatures(raw).replace(/\r\n?/g, "\n").trim();
    if (!text) return "";

    text = text.replace(
      /([A-Za-z]+)-[ \t]*\n[ \t]*([a-z][A-Za-z]*)/g,
      function (_m, left, right) {
        if (HYPHEN_KEEP_PREFIXES.has(left.toLowerCase())) {
          return left + "-" + right;
        }
        return left + right;
      }
    );

    text = text.replace(/\s+/g, " ").trim();
    // Strip outer stray quotes/punctuation only when selecting single words
    return text;
  }

  function normalizeTermKey(term) {
    return normalizeTermText(term).toLowerCase();
  }

  function isMeaningfulTranslation(candidate, sourceText) {
    if (typeof candidate !== "string") return false;
    const clean = candidate.replace(/\s+/g, " ").trim();
    if (!clean) return false;
    for (const re of LOADING_TEXT_PATTERNS) {
      if (re.test(clean)) return false;
    }
    if (sourceText) {
      const cleanSrc = normalizeTermText(sourceText).toLowerCase();
      if (clean.toLowerCase() === cleanSrc) return false;
    }
    return true;
  }

  function hasValidBoundaries(text, start, end) {
    const firstChar = text[start];
    const lastChar = text[end - 1];

    if (firstChar && WORD_CHAR_RE.test(firstChar) && start > 0) {
      const prev = text[start - 1];
      if (WORD_CHAR_RE.test(prev)) {
        return false;
      }
      if (prev === "-" && start >= 2 && WORD_CHAR_RE.test(text[start - 2])) {
        return false;
      }
    }

    if (lastChar && WORD_CHAR_RE.test(lastChar) && end < text.length) {
      const next = text[end];
      if (WORD_CHAR_RE.test(next)) {
        return false;
      }
      if (
        next === "-" &&
        end + 1 < text.length &&
        WORD_CHAR_RE.test(text[end + 1])
      ) {
        return false;
      }
    }

    return true;
  }

  /**
   * Matches all non-overlapping occurrences of saved terms across a page text stream.
   * Longest phrases win first; case-insensitive; word-boundary safe.
   *
   * @param {string} pageText
   * @param {Array<{ key: string, term: string, translation: string, source?: string }>} entries
   * @returns {Array<{ start: number, end: number, key: string, term: string, translation: string, source: string }>}
   */
  function findPageTermMatches(pageText, entries) {
    if (!pageText || !Array.isArray(entries) || entries.length === 0) {
      return [];
    }

    const sorted = entries
      .filter((e) => e && e.term && e.translation)
      .map((e) => ({
        key: e.key || normalizeTermKey(e.term),
        term: normalizeTermText(e.term),
        lowerTerm: normalizeTermText(e.term).toLowerCase(),
        translation: String(e.translation).trim(),
        source: e.source || "saved",
      }))
      .filter((e) => e.lowerTerm.length >= 2 && e.translation.length > 0)
      .sort((a, b) => {
        if (b.lowerTerm.length !== a.lowerTerm.length) {
          return b.lowerTerm.length - a.lowerTerm.length;
        }
        // Prefer explicitly saved terms over imported annotation comments
        if (a.source !== b.source) {
          return a.source === "saved" ? -1 : 1;
        }
        return 0;
      });

    if (sorted.length === 0) return [];

    const lowerPage = pageText.toLowerCase();
    const occupied = new Uint8Array(pageText.length);
    const matches = [];

    const canPlace = (start, end) => {
      for (let i = start; i < end; i++) {
        if (occupied[i]) return false;
      }
      return true;
    };

    const place = (match) => {
      for (let i = match.start; i < match.end; i++) {
        occupied[i] = 1;
      }
      matches.push(match);
    };

    for (const entry of sorted) {
      const needle = entry.lowerTerm;
      let pos = 0;
      while (pos <= lowerPage.length - needle.length) {
        const idx = lowerPage.indexOf(needle, pos);
        if (idx === -1) break;
        const end = idx + needle.length;
        if (hasValidBoundaries(pageText, idx, end) && canPlace(idx, end)) {
          place({
            start: idx,
            end,
            key: entry.key,
            term: entry.term,
            translation: entry.translation,
            source: entry.source,
          });
        }
        pos = idx + 1;
      }
    }

    matches.sort((a, b) => a.start - b.start);
    return matches;
  }

  /**
   * Builds a unified normalized text stream from ordered PDF.js text segments,
   * joining hyphenated line wraps and inserting spaces between separated spans
   * while keeping a character-to-segment offset table for Range.getClientRects().
   *
   * @param {Array<{ text: string, node?: any, sameLine?: boolean, visualGap?: number }>} segments
   */
  function buildPdfTextStream(segments) {
    let stream = "";
    const charMap = []; // Array of { segIndex, offset } or null for synthetic spaces

    for (let sIdx = 0; sIdx < segments.length; sIdx++) {
      const seg = segments[sIdx];
      const raw = seg.text || "";
      if (!raw) continue;

      if (stream.length > 0) {
        const lastChar = stream[stream.length - 1];
        const firstChar = raw[0];

        // Handle PDF line-wrap hyphenation: "trans-" + newline + "former" -> "transformer"
        if (
          seg.sameLine === false &&
          lastChar === "-" &&
          /[a-z]/.test(firstChar) &&
          stream.length >= 2 &&
          /[A-Za-z]/.test(stream[stream.length - 2])
        ) {
          // Extract preceding word fragment to check compound prefixes
          let wordStart = stream.length - 2;
          while (wordStart > 0 && /[A-Za-z]/.test(stream[wordStart - 1])) {
            wordStart--;
          }
          const prefix = stream.slice(wordStart, stream.length - 1).toLowerCase();
          if (!HYPHEN_KEEP_PREFIXES.has(prefix)) {
            // Drop soft wrap hyphen
            stream = stream.slice(0, -1);
            charMap.pop();
          }
        } else {
          const prevIsSpace = /\s/.test(lastChar);
          const nextIsSpace = /\s/.test(firstChar);
          const gapThresh =
            typeof seg.spaceThreshold === "number" ? seg.spaceThreshold : 1.8;
          const needsSpace =
            !prevIsSpace &&
            !nextIsSpace &&
            (seg.sameLine === false ||
              (typeof seg.visualGap === "number" && seg.visualGap > gapThresh));
          if (needsSpace) {
            stream += " ";
            charMap.push(null);
          }
        }
      }

      for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/\s/.test(ch)) {
          if (stream.length > 0 && stream[stream.length - 1] !== " ") {
            stream += " ";
            charMap.push({ segIndex: sIdx, offset: i });
          }
        } else {
          stream += ch;
          charMap.push({ segIndex: sIdx, offset: i });
        }
      }
    }

    return { text: stream, charMap };
  }

  /**
   * Resolves a [start, end) match in the text stream back to DOM start/end segment coordinates.
   */
  function resolveStreamRange(charMap, start, end) {
    let firstPos = null;
    let lastPos = null;
    for (let i = start; i < end; i++) {
      const m = charMap[i];
      if (m) {
        if (!firstPos) firstPos = m;
        lastPos = m;
      }
    }
    if (!firstPos || !lastPos) return null;
    return {
      startSegIndex: firstPos.segIndex,
      startOffset: firstPos.offset,
      endSegIndex: lastPos.segIndex,
      endOffset: lastPos.offset + 1,
    };
  }

  function charWidthWeight(ch) {
    if (!ch) return 500;
    const known = PROPORTIONAL_CHAR_WIDTHS[ch];
    if (known !== undefined) return known;
    if (ch.charCodeAt(0) > 0x2e80) return 960;
    return 500;
  }

  /**
   * Computes proportional horizontal sub-slice [fracStart, fracEnd] inside a PDF text run.
   * Uses a real Canvas 2D measureFn (with embedded PDF font metrics) when provided,
   * falling back to accurate serif AFM proportional character widths.
   */
  function computeProportionalSlice(str, startOffset, endOffset, measureFn) {
    if (!str || str.length === 0) return { fracStart: 0, fracEnd: 1 };
    const s = Math.max(0, Math.min(str.length, startOffset));
    const e = Math.max(s, Math.min(str.length, endOffset));
    if (s === 0 && e === str.length) {
      return { fracStart: 0, fracEnd: 1 };
    }

    if (typeof measureFn === "function") {
      try {
        const totalW = measureFn(str);
        if (Number.isFinite(totalW) && totalW > 0) {
          const beforeW = s > 0 ? measureFn(str.slice(0, s)) : 0;
          const untilEndW = e < str.length ? measureFn(str.slice(0, e)) : totalW;
          if (
            Number.isFinite(beforeW) &&
            Number.isFinite(untilEndW) &&
            untilEndW >= beforeW
          ) {
            return {
              fracStart: Math.max(0, Math.min(1, beforeW / totalW)),
              fracEnd: Math.max(0, Math.min(1, untilEndW / totalW)),
            };
          }
        }
      } catch {
        // Fall through to AFM width table
      }
    }

    let total = 0;
    let before = 0;
    let untilEnd = 0;
    for (let i = 0; i < str.length; i++) {
      const w = charWidthWeight(str[i]);
      if (i < s) before += w;
      if (i < e) untilEnd += w;
      total += w;
    }
    if (total <= 0) return { fracStart: 0, fracEnd: 1 };
    return {
      fracStart: before / total,
      fracEnd: untilEnd / total,
    };
  }

  function pdfRectToPctRect(pdfRect, viewport) {
    const vpWidth = viewport?.width || 0;
    const vpHeight = viewport?.height || 0;
    if (vpWidth <= 0 || vpHeight <= 0) return null;

    let x1, y1, x2, y2;
    if (typeof viewport.convertToViewportRectangle === "function") {
      const vr = viewport.convertToViewportRectangle(pdfRect);
      x1 = Math.min(vr[0], vr[2]);
      x2 = Math.max(vr[0], vr[2]);
      y1 = Math.min(vr[1], vr[3]);
      y2 = Math.max(vr[1], vr[3]);
    } else {
      const vb = viewport.viewBox || [0, 0, vpWidth, vpHeight];
      const vbW = vb[2] - vb[0] || vpWidth;
      const vbH = vb[3] - vb[1] || vpHeight;
      x1 = ((pdfRect[0] - vb[0]) / vbW) * vpWidth;
      x2 = ((pdfRect[2] - vb[0]) / vbW) * vpWidth;
      y1 = ((vb[3] - pdfRect[3]) / vbH) * vpHeight;
      y2 = ((vb[3] - pdfRect[1]) / vbH) * vpHeight;
    }

    const xPct = (x1 / vpWidth) * 100;
    const yPct = (y1 / vpHeight) * 100;
    const wPct = ((x2 - x1) / vpWidth) * 100;
    const hPct = ((y2 - y1) / vpHeight) * 100;
    if (wPct <= 0 || hPct <= 0) return null;
    return { xPct, yPct, wPct, hPct };
  }

  /**
   * Matches saved terms directly against Zotero's exact per-character PDF bounding boxes
   * (from _pdfPages[i].chars or getTextContent({ includeChars: true })), producing 0px-error
   * highlight rectangles identical to Zotero's own native PDF text selection.
   *
   * @param {Array<{ text: string, rect: number[], inlineRect?: number[], spaceAfter?: boolean, lineBreakAfter?: boolean, ignorable?: boolean }>} chars
   * @param {{ width: number, height: number, viewBox?: number[], convertToViewportRectangle?: (r: number[]) => number[] }} viewport
   * @param {Array<{ key: string, term: string, translation: string, source?: string }>} entries
   */
  function matchPdfChars(chars, viewport, entries) {
    if (
      !Array.isArray(chars) ||
      chars.length === 0 ||
      !viewport ||
      !Array.isArray(entries) ||
      entries.length === 0
    ) {
      return [];
    }

    let stream = "";
    const charMap = []; // index into `chars`, or null for synthetic spaces
    let prev = null;

    for (let i = 0; i < chars.length; i++) {
      const ch = chars[i];
      if (!ch || ch.ignorable) continue;
      const rawText = expandLigatures(typeof ch.text === "string" ? ch.text : "");
      if (!rawText) continue;

      const r = ch.rect;
      const rawHasNums =
        Array.isArray(r) &&
        r.length >= 4 &&
        Number.isFinite(r[0]) &&
        Number.isFinite(r[1]) &&
        Number.isFinite(r[2]) &&
        Number.isFinite(r[3]);

      const x1 = rawHasNums ? Math.min(r[0], r[2]) : 0;
      const x2 = rawHasNums ? Math.max(r[0], r[2]) : 0;
      const y1 = rawHasNums ? Math.min(r[1], r[3]) : 0;
      const y2 = rawHasNums ? Math.max(r[1], r[3]) : 0;
      const hasRect = rawHasNums && x2 > x1 && y2 > y1;
      const h = hasRect ? Math.max(1, y2 - y1) : 10;
      const midY = hasRect ? (y1 + y2) / 2 : 0;

      if (stream.length > 0 && prev) {
        let sameLine = true;
        if (prev.lineBreakAfter) {
          sameLine = false;
        } else if (hasRect && prev.hasRect) {
          const yTol = Math.max(2.5, Math.min(h, prev.h) * 0.65);
          sameLine =
            Math.abs(midY - prev.midY) <= yTol &&
            x1 >= prev.x1 - Math.max(4, prev.h * 0.5);
        }

        const lastChar = stream[stream.length - 1];
        const firstChar = rawText[0];

        if (
          !sameLine &&
          lastChar === "-" &&
          /[a-z]/.test(firstChar) &&
          stream.length >= 2 &&
          /[A-Za-z]/.test(stream[stream.length - 2])
        ) {
          let wordStart = stream.length - 2;
          while (wordStart > 0 && /[A-Za-z]/.test(stream[wordStart - 1])) {
            wordStart--;
          }
          const prefix = stream.slice(wordStart, stream.length - 1).toLowerCase();
          if (!HYPHEN_KEEP_PREFIXES.has(prefix)) {
            stream = stream.slice(0, -1);
            charMap.pop();
          }
        } else if (!/\s/.test(lastChar) && !/\s/.test(firstChar)) {
          const gap = sameLine && hasRect && prev.hasRect ? x1 - prev.x2 : 0;
          const fontRef = Math.max(prev.h, h, 6);
          const needsSpace =
            prev.spaceAfter || !sameLine || gap > fontRef * 0.18;
          if (needsSpace) {
            stream += " ";
            charMap.push(null);
          }
        }
      }

      for (let k = 0; k < rawText.length; k++) {
        const c = rawText[k];
        if (/\s/.test(c)) {
          if (stream.length > 0 && stream[stream.length - 1] !== " ") {
            stream += " ";
            charMap.push(null);
          }
        } else {
          stream += c;
          charMap.push(i);
        }
      }

      if (hasRect && !/^\s+$/.test(rawText)) {
        prev = {
          hasRect: true,
          x1,
          x2,
          y1,
          y2,
          h,
          midY,
          spaceAfter: Boolean(ch.spaceAfter),
          lineBreakAfter: Boolean(ch.lineBreakAfter),
        };
      } else if (prev) {
        if (/^\s+$/.test(rawText) || ch.spaceAfter) {
          prev.spaceAfter = true;
        }
        if (ch.lineBreakAfter) {
          prev.lineBreakAfter = true;
        }
      }
    }

    if (!stream) return [];

    const matches = findPageTermMatches(stream, entries);
    if (matches.length === 0) return [];

    const results = [];
    for (const match of matches) {
      const seenIdx = new Set();
      const lineBoxes = [];

      for (let pos = match.start; pos < match.end; pos++) {
        const cIdx = charMap[pos];
        if (cIdx === null || cIdx === undefined || seenIdx.has(cIdx)) continue;
        seenIdx.add(cIdx);

        const ch = chars[cIdx];
        const r = ch?.rect;
        if (!Array.isArray(r) || r.length < 4) continue;
        const x1 = Math.min(r[0], r[2]);
        const x2 = Math.max(r[0], r[2]);
        const ir =
          Array.isArray(ch.inlineRect) && ch.inlineRect.length >= 4
            ? ch.inlineRect
            : r;
        const y1 = Math.min(ir[1], ir[3]);
        const y2 = Math.max(ir[1], ir[3]);
        if (!(x2 > x1 && y2 > y1)) continue;

        const h = y2 - y1;
        const midY = (y1 + y2) / 2;

        const prevBox =
          lineBoxes.length > 0 ? lineBoxes[lineBoxes.length - 1] : null;
        if (prevBox) {
          const refH = Math.max(prevBox.h, h, 6);
          const sameLine =
            Math.abs(midY - prevBox.midY) <= Math.max(3, refH * 0.72);
          const reasonableGap =
            x1 - prevBox.x2 <= refH * 2.5 && x1 >= prevBox.x1 - 2;
          if (sameLine && reasonableGap) {
            prevBox.x1 = Math.min(prevBox.x1, x1);
            prevBox.x2 = Math.max(prevBox.x2, x2);
            prevBox.y1 = Math.min(prevBox.y1, y1);
            prevBox.y2 = Math.max(prevBox.y2, y2);
            prevBox.h = prevBox.y2 - prevBox.y1;
            prevBox.midY = (prevBox.y1 + prevBox.y2) / 2;
            continue;
          }
        }

        lineBoxes.push({ x1, y1, x2, y2, h, midY });
      }

      const pctRects = [];
      for (const b of lineBoxes) {
        const pct = pdfRectToPctRect([b.x1, b.y1, b.x2, b.y2], viewport);
        if (pct) pctRects.push(pct);
      }

      if (pctRects.length > 0) {
        results.push({
          key: match.key,
          term: match.term,
          translation: match.translation,
          source: match.source,
          pctRects,
        });
      }
    }

    return results;
  }

  /**
   * Converts PDF.js getTextContent().items into percentage-space match hitboxes
   * on a page — works even when Zotero's custom PDF reader omits DOM .textLayer spans.
   *
   * @param {Array<{ str: string, transform: number[], width?: number, height?: number, fontName?: string, hasEOL?: boolean }>} items
   * @param {{ width: number, height: number, viewBox?: number[], convertToViewportRectangle?: (r: number[]) => number[] }} viewport
   * @param {Array<{ key: string, term: string, translation: string, source?: string }>} entries
   * @param {{ measureText?: (substr: string, seg: any) => number }} [options]
   */
  function matchPdfTextContentItems(items, viewport, entries, options) {
    if (!Array.isArray(items) || items.length === 0 || !viewport) return [];
    const vpWidth = viewport.width || 0;
    const vpHeight = viewport.height || 0;
    if (vpWidth <= 0 || vpHeight <= 0) return [];
    const measureTextOpt =
      options && typeof options.measureText === "function"
        ? options.measureText
        : null;

    const segments = [];
    let prevTy = null;
    let prevRightX = null;
    let prevFontH = 10;

    for (const item of items) {
      const rawStr = item && typeof item.str === "string" ? item.str : "";
      const str = expandLigatures(rawStr);
      if (!str || !Array.isArray(item.transform) || item.transform.length < 6) {
        continue;
      }
      const tr = item.transform;
      const tx = Number(tr[4]) || 0;
      const ty = Number(tr[5]) || 0;
      const fontH =
        Math.abs(Number(item.height) || 0) ||
        Math.hypot(Number(tr[2]) || 0, Number(tr[3]) || 0) ||
        Math.hypot(Number(tr[0]) || 0, Number(tr[1]) || 0) ||
        10;
      const width =
        Math.abs(Number(item.width) || 0) || fontH * str.length * 0.48;

      let sameLine = true;
      let visualGap = 0;
      let spaceThreshold = Math.max(1.1, fontH * 0.18);
      if (prevTy !== null) {
        sameLine = Math.abs(ty - prevTy) <= Math.max(3, prevFontH * 0.55);
        visualGap = sameLine && prevRightX !== null ? tx - prevRightX : 0;
        spaceThreshold = Math.max(1.1, Math.min(prevFontH, fontH) * 0.18);
      }

      segments.push({
        text: str,
        tx,
        ty,
        width,
        fontH,
        fontName: item.fontName || "",
        sameLine,
        visualGap,
        spaceThreshold,
      });

      if (str.trim().length > 0 || width > 0) {
        prevTy = ty;
        prevRightX = tx + width;
        prevFontH = fontH;
      }
    }

    if (segments.length === 0) return [];

    const { text: streamText, charMap } = buildPdfTextStream(segments);
    const matches = findPageTermMatches(streamText, entries);
    if (matches.length === 0) return [];

    const toPctRect = (pdfRect) => pdfRectToPctRect(pdfRect, viewport);

    const mergePctRects = (rects) => {
      if (rects.length <= 1) return rects;
      const merged = [{ ...rects[0] }];
      for (let i = 1; i < rects.length; i++) {
        const prev = merged[merged.length - 1];
        const cur = rects[i];
        const sameLine =
          Math.abs(cur.yPct - prev.yPct) <= 0.8 &&
          Math.abs(cur.hPct - prev.hPct) <= 0.8;
        const adjacent =
          cur.xPct <= prev.xPct + prev.wPct + 2.4 &&
          cur.xPct + cur.wPct >= prev.xPct - 0.5;
        if (sameLine && adjacent) {
          const minX = Math.min(prev.xPct, cur.xPct);
          const maxX = Math.max(prev.xPct + prev.wPct, cur.xPct + cur.wPct);
          const minY = Math.min(prev.yPct, cur.yPct);
          const maxY = Math.max(prev.yPct + prev.hPct, cur.yPct + cur.hPct);
          prev.xPct = minX;
          prev.yPct = minY;
          prev.wPct = maxX - minX;
          prev.hPct = maxY - minY;
        } else {
          merged.push({ ...cur });
        }
      }
      return merged;
    };

    const results = [];
    for (const match of matches) {
      // Collect per-segment character intervals covered by this match (skipping whitespace)
      const segSpans = new Map();
      for (let pos = match.start; pos < match.end; pos++) {
        if (/\s/.test(streamText[pos])) continue;
        const mapped = charMap[pos];
        if (!mapped) continue;
        const cur = segSpans.get(mapped.segIndex);
        if (!cur) {
          segSpans.set(mapped.segIndex, {
            start: mapped.offset,
            end: mapped.offset + 1,
          });
        } else {
          cur.start = Math.min(cur.start, mapped.offset);
          cur.end = Math.max(cur.end, mapped.offset + 1);
        }
      }

      const rawPctRects = [];
      for (const [segIdx, span] of segSpans.entries()) {
        const seg = segments[segIdx];
        if (!seg || !seg.text.trim()) continue;
        const segMeasureFn = measureTextOpt
          ? (sub) => measureTextOpt(sub, seg)
          : null;
        const { fracStart, fracEnd } = computeProportionalSlice(
          seg.text,
          span.start,
          span.end,
          segMeasureFn
        );
        const rx1 = seg.tx + seg.width * fracStart;
        const rx2 = seg.tx + seg.width * fracEnd;
        const ry1 = seg.ty - seg.fontH * 0.18;
        const ry2 = seg.ty + seg.fontH * 0.92;
        const pct = toPctRect([rx1, ry1, rx2, ry2]);
        if (pct) rawPctRects.push(pct);
      }

      const pctRects = mergePctRects(rawPctRects);
      if (pctRects.length > 0) {
        results.push({
          key: match.key,
          term: match.term,
          translation: match.translation,
          source: match.source,
          pctRects,
        });
      }
    }

    return results;
  }

  const exported = {
    normalizeTermText,
    normalizeTermKey,
    expandLigatures,
    cleanTranslationText,
    isMeaningfulTranslation,
    findPageTermMatches,
    buildPdfTextStream,
    resolveStreamRange,
    matchPdfChars,
    matchPdfTextContentItems,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  } else {
    root.ZHGMatcher = exported;
  }
})(this);
