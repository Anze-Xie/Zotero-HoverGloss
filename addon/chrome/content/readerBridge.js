/* global Zotero, Components, globalThis */
(function (root) {
  "use strict";

  const STYLE_ELEMENT_ID = "zhg-apple-glass-styles";
  const SHOW_TEXT_FILTER = 4; // NodeFilter.SHOW_TEXT

  /**
   * Safely clones a plain options object into a content/iframe window compartment
   * so Gecko XrayWrappers allow PDF.js methods (getTextContent / getViewport) to read its flags.
   */
  function cloneIntoWindow(obj, targetWin) {
    if (!targetWin || !obj || typeof obj !== "object") return obj;
    try {
      if (typeof Components !== "undefined" && Components.utils?.cloneInto) {
        return Components.utils.cloneInto(obj, targetWin);
      }
    } catch {
      // Try next strategy
    }
    try {
      if (globalThis.Cu && typeof globalThis.Cu.cloneInto === "function") {
        return globalThis.Cu.cloneInto(obj, targetWin);
      }
    } catch {
      // Try next strategy
    }
    try {
      const WinObj = targetWin.wrappedJSObject?.Object || targetWin.Object;
      if (WinObj) {
        const cloned = new WinObj();
        for (const [k, v] of Object.entries(obj)) {
          cloned[k] = v;
        }
        return cloned;
      }
    } catch {
      // Fall back to original object
    }
    return obj;
  }

  const NATIVE_POPUP_LABELS = new Set([
    "copy",
    "复制",
    "添加大纲",
    "添加书签",
    "add to outline",
    "add bookmark",
    "translate",
    "翻译",
    "add to note",
    "添加到笔记",
    "highlight",
    "高亮",
    "underline",
    "下划线",
    "保存气泡",
    "已保存",
    "更新气泡",
  ]);

  function parseOpaqueLuminance(bg) {
    if (!bg || bg === "transparent") return null;
    const m = bg.match(
      /rgba?\(\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?:\s*,\s*(\d*\.?\d+))?\s*\)/
    );
    if (!m) return null;
    const alpha = m[4] !== undefined ? Number(m[4]) : 1;
    if (alpha < 0.15) return null; // Ignore transparent rgba(0, 0, 0, 0)
    return 0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3]);
  }

  /**
   * Accurately detects Dark vs Light/Sepia mode in Zotero 7–11 reader iframes
   * without being fooled by transparent rgba(0, 0, 0, 0) body backgrounds.
   */
  function detectDarkTheme(win, doc) {
    try {
      const rootEl = doc?.documentElement;
      if (rootEl) {
        const attrs = [
          rootEl.getAttribute("data-theme"),
          rootEl.getAttribute("data-color-scheme"),
          rootEl.getAttribute("theme"),
          doc.body?.getAttribute("data-theme"),
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();

        if (attrs.includes("dark")) return true;
        if (
          attrs.includes("light") ||
          attrs.includes("sepia") ||
          attrs.includes("snow")
        ) {
          return false;
        }
      }

      const probes = [
        doc.getElementById("viewerContainer"),
        doc.querySelector(".selection-popup, .popup"),
        doc.body,
        rootEl,
      ].filter(Boolean);

      for (const el of probes) {
        const bg = win.getComputedStyle(el).backgroundColor;
        const lum = parseOpaqueLuminance(bg);
        if (lum !== null) {
          return lum < 115;
        }
      }

      // Check chrome window theme attribute if inner background is transparent
      const topDoc = win?.top?.document;
      const topRoot = topDoc?.documentElement;
      if (topRoot) {
        const topScheme = (
          topRoot.getAttribute("data-color-scheme") ||
          topRoot.getAttribute("lwt-tree") ||
          ""
        ).toLowerCase();
        if (topScheme.includes("dark")) return true;
        if (topScheme.includes("light")) return false;
      }
    } catch {
      // Default to light frosted glass
    }
    return false;
  }

  /**
   * Merges contiguous ClientRects belonging to the same line fragment
   * (e.g. PDF.js splitting "Everting" across two adjacent spans).
   */
  function mergeLineRects(rawRects) {
    const valid = [];
    for (let i = 0; i < rawRects.length; i++) {
      const r = rawRects[i];
      if (r.width >= 2 && r.height >= 2) {
        valid.push({
          left: r.left,
          top: r.top,
          right: r.right,
          bottom: r.bottom,
        });
      }
    }
    if (valid.length <= 1) return valid;

    const merged = [valid[0]];
    for (let i = 1; i < valid.length; i++) {
      const prev = merged[merged.length - 1];
      const cur = valid[i];
      const sameLine =
        Math.abs(cur.top - prev.top) <= 4 &&
        Math.abs(cur.bottom - prev.bottom) <= 4;
      const adjacent = cur.left <= prev.right + 4 && cur.right >= prev.left - 2;

      if (sameLine && adjacent) {
        prev.left = Math.min(prev.left, cur.left);
        prev.top = Math.min(prev.top, cur.top);
        prev.right = Math.max(prev.right, cur.right);
        prev.bottom = Math.max(prev.bottom, cur.bottom);
      } else {
        merged.push(cur);
      }
    }
    return merged;
  }

  /**
   * Reads the live translation produced by Translate for Zotero (windingwind/zotero-pdf-translate)
   * from the selection popup DOM (including textareas, contenteditable, shadow DOM, sibling
   * plugin wrappers, and nearby floating nodes), global plugin state, or the chrome translate pane.
   */
  function extractTranslateForZoteroText(
    popupRoot,
    ourBar,
    reader,
    selectedText,
    matcher,
    doc
  ) {
    const cleanVal = (raw) =>
      typeof matcher.cleanTranslationText === "function"
        ? matcher.cleanTranslationText(String(raw || ""))
        : String(raw || "").replace(/\s+/g, " ").trim();

    const isUsable = (val) => {
      if (!matcher.isMeaningfulTranslation(val, selectedText)) return false;
      const clean = cleanVal(val);
      if (!clean) return false;
      if (NATIVE_POPUP_LABELS.has(clean.toLowerCase())) return false;
      return true;
    };

    const readControlValue = (el) => {
      if (!el) return "";
      const tag = (el.tagName || "").toLowerCase();
      const isFormControl =
        tag === "textarea" || tag === "input" || tag === "textbox";
      const candidates = [];

      if (isFormControl) {
        try {
          if (typeof el.value === "string" && el.value) candidates.push(el.value);
        } catch {
          // Ignore Xray property error
        }
        try {
          const unwrapped = el.wrappedJSObject;
          if (
            unwrapped &&
            typeof unwrapped.value === "string" &&
            unwrapped.value
          ) {
            candidates.push(unwrapped.value);
          }
        } catch {
          // Ignore Xray unwrap error
        }
      } else {
        // For non-form containers, avoid textContent when style/script/select children exist
        // (prevents capturing raw CSS or translation engine dropdown lists while loading).
        try {
          if (typeof el.innerText === "string" && el.innerText) {
            candidates.push(el.innerText);
          }
        } catch {
          // Ignore
        }
        if (
          candidates.length === 0 &&
          !el.querySelector?.("style, script, select, option, button")
        ) {
          try {
            if (typeof el.textContent === "string" && el.textContent) {
              candidates.push(el.textContent);
            }
          } catch {
            // Ignore
          }
        }
      }

      for (const c of candidates) {
        const trimmed = String(c).replace(/\s+/g, " ").trim();
        // Reject CSS/code snippets or accidental UI dumps
        if (!trimmed || /[{}]/.test(trimmed)) continue;
        return trimmed;
      }
      return "";
    };

    const collectWithShadow = (rootEl, selector) => {
      const results = [];
      if (!rootEl) return results;
      const visited = new Set();
      const queue = [rootEl];
      while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur || visited.has(cur)) continue;
        visited.add(cur);
        try {
          const matches = cur.querySelectorAll?.(selector);
          if (matches) {
            for (let i = 0; i < matches.length; i++) {
              results.push(matches[i]);
            }
          }
          const allEls = cur.querySelectorAll?.("*");
          if (allEls) {
            for (let i = 0; i < allEls.length; i++) {
              const el = allEls[i];
              if (el?.shadowRoot && !visited.has(el.shadowRoot)) {
                queue.push(el.shadowRoot);
              }
              if (
                (el?.tagName || "").toLowerCase() === "iframe" &&
                el.contentDocument?.body &&
                !visited.has(el.contentDocument.body)
              ) {
                queue.push(el.contentDocument.body);
              }
            }
          }
        } catch {
          // Ignore inaccessible DOM/shadow/iframe
        }
      }
      return results;
    };

    let hasPopupTextarea = false;

    if (popupRoot) {
      // Pass 1: Textareas, text inputs, XUL textboxes, and contenteditable boxes
      const controls = collectWithShadow(
        popupRoot,
        "textarea, input[type='text'], textbox, [contenteditable='true'], [contenteditable='']"
      );
      for (const ta of controls) {
        if (ourBar && (ta === ourBar || ourBar.contains(ta))) continue;
        const tag = (ta.tagName || "").toLowerCase();
        if (
          tag === "textarea" ||
          tag === "textbox" ||
          ta.getAttribute?.("contenteditable") !== null
        ) {
          hasPopupTextarea = true;
        }
        const val = readControlValue(ta);
        if (isUsable(val)) return cleanVal(val);
      }

      // IMPORTANT: When Translate for Zotero's textarea is already mounted in the popup
      // (but still empty / loading), DO NOT scrape sibling divs, hidden option lists, or style tags!
      // Wait cleanly until the textarea receives the finished translation (or task finishes below).
      if (!hasPopupTextarea) {
        // Pass 2: Elements tagged with translate class/id (only when no textarea exists)
        const translateNodes = collectWithShadow(
          popupRoot,
          '[id*="translate" i], [class*="translate" i]'
        );
        for (const node of translateNodes) {
          if (
            ourBar &&
            (node === ourBar || ourBar.contains(node) || node.contains(ourBar))
          ) {
            continue;
          }
          const innerTa = node.querySelector?.(
            "textarea, [contenteditable='true'], [contenteditable='']"
          );
          if (innerTa) {
            hasPopupTextarea = true;
            const innerVal = readControlValue(innerTa);
            if (isUsable(innerVal)) return cleanVal(innerVal);
            continue;
          }
          const txt = readControlValue(node);
          if (isUsable(txt) && txt.length <= 800) return cleanVal(txt);
        }
      }

      // Pass 3: Deep walk inside popupRoot only when Translate for Zotero rendered no textarea at all
      if (!hasPopupTextarea) {
        const stack = [popupRoot];
        const walked = new Set();
        while (stack.length > 0) {
          const node = stack.shift();
          if (!node || walked.has(node)) continue;
          walked.add(node);
          if (ourBar && (node === ourBar || ourBar.contains(node))) continue;

          const tag = (node.tagName || "").toLowerCase();
          if (
            tag === "button" ||
            tag === "toolbarbutton" ||
            tag === "svg" ||
            tag === "style" ||
            tag === "script" ||
            tag === "select" ||
            tag === "option"
          ) {
            continue;
          }

          if (node.shadowRoot && !walked.has(node.shadowRoot)) {
            const sKids = node.shadowRoot.children || [];
            for (let i = 0; i < sKids.length; i++) stack.push(sKids[i]);
          }

          const wrapsBar = ourBar ? node.contains(ourBar) : false;
          const hasNativeBtns = Boolean(
            node.querySelector?.(
              'button, toolbarbutton, select, style, script, [class*="color"], [data-l10n-id="pdfReader-add-to-note"]'
            )
          );
          if (!wrapsBar && !hasNativeBtns) {
            const txt = readControlValue(node);
            if (
              txt &&
              txt.length <= 800 &&
              isUsable(txt) &&
              /[\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]/.test(txt)
            ) {
              return cleanVal(txt);
            }
          }

          const kids = node.children || [];
          for (let i = 0; i < kids.length; i++) {
            stack.push(kids[i]);
          }
        }
      }
    }

    // Pass 4: Whole-document geometric fallback near ourBar (only if popup had no textarea)
    const ownerDoc = doc || ourBar?.ownerDocument || null;
    if (!hasPopupTextarea && ownerDoc && ourBar?.isConnected) {
      try {
        const barRect = ourBar.getBoundingClientRect();
        if (barRect.width > 0 && barRect.height > 0) {
          const nearbyNodes = ownerDoc.querySelectorAll(
            "textarea, [contenteditable='true'], [contenteditable='']"
          );
          for (let i = 0; i < nearbyNodes.length; i++) {
            const el = nearbyNodes[i];
            if (!el || ourBar.contains(el) || el.contains(ourBar)) continue;
            if (
              el.closest?.(
                ".sidebar, #sidebarView, .zhg-sidebar-panel, .zhg-manager"
              )
            ) {
              continue;
            }
            const r = el.getBoundingClientRect();
            if (r.width < 10 || r.height < 8) continue;
            const dx = Math.max(0, r.left - barRect.right, barRect.left - r.right);
            const dy = Math.max(0, r.top - barRect.bottom, barRect.top - r.bottom);
            if (dx <= 260 && dy <= 420) {
              hasPopupTextarea = true;
              const val = readControlValue(el);
              if (isUsable(val) && val.length <= 800) {
                return cleanVal(val);
              }
            }
          }
        }
      } catch {
        // Ignore document scan errors
      }
    }

    // Pass 5: Direct lookup from Translate for Zotero in-memory task queue (completed tasks only)
    try {
      const mainWin =
        typeof Zotero.getMainWindow === "function"
          ? Zotero.getMainWindow()
          : null;
      const candidates = [
        Zotero.PDFTranslate,
        Zotero.ZoteroPDFTranslate,
        mainWin?.Zotero?.PDFTranslate,
        mainWin?.Zotero?.ZoteroPDFTranslate,
        globalThis.addon,
      ];
      const stripPunct = (s) =>
        matcher
          .normalizeTermKey(s || "")
          .replace(/^[\s"'“”‘’()[\].,;:!?]+|[\s"'“”‘’()[\].,;:!?]+$/g, "");
      const curKey = matcher.normalizeTermKey(selectedText);
      const curLoose = stripPunct(selectedText);

      for (const ext of candidates) {
        if (!ext?.data?.translate) continue;
        const tasks = [];
        if (ext.data.translate.lastTask) {
          tasks.push(ext.data.translate.lastTask);
        }
        const queue = ext.data.translate.queue;
        if (Array.isArray(queue)) {
          for (let i = queue.length - 1; i >= 0; i--) {
            if (queue[i]) tasks.push(queue[i]);
          }
        }
        for (const task of tasks) {
          const status = String(task.status || "").toLowerCase();
          if (
            status &&
            status !== "success" &&
            status !== "done" &&
            status !== "finished"
          ) {
            continue;
          }
          const taskRaw = matcher.normalizeTermKey(task.raw || "");
          const taskLoose = stripPunct(task.raw || "");
          if (
            taskRaw &&
            (taskRaw === curKey || (curLoose && taskLoose === curLoose)) &&
            isUsable(task.result || "")
          ) {
            return cleanVal(task.result);
          }
        }
      }
    } catch {
      // Ignore cross-compartment access errors
    }

    // Pass 6: Chrome right-hand translate pane (only when popup has no textarea or raw matches)
    try {
      const chromeWin =
        reader?._iframeWindow?.top ||
        (typeof Zotero.getMainWindow === "function"
          ? Zotero.getMainWindow()
          : null);
      const chromeDoc = chromeWin?.document;
      if (chromeDoc) {
        const paneRaw = chromeDoc.querySelector(
          '#zotero-pdf-translate-raw, textarea[id*="pdf-translate"][id*="raw" i]'
        );
        const rawMatches =
          paneRaw &&
          matcher.normalizeTermKey(paneRaw.value || "") ===
            matcher.normalizeTermKey(selectedText);
        if (!hasPopupTextarea || rawMatches) {
          const paneResult = chromeDoc.querySelector(
            '#zotero-pdf-translate-result, textarea[id*="pdf-translate"][id*="result" i], textarea[id*="translate-result" i]'
          );
          if (paneResult && isUsable(paneResult.value)) {
            return cleanVal(paneResult.value);
          }
        }
      }
    } catch {
      // Ignore if chrome pane is unavailable
    }

    return "";
  }

  /**
   * Controls a single PDF.js document window (the nested iframe inside Zotero's reader,
   * supporting both primary view and split-screen secondary view):
   * - Non-invasive .textLayer scanning via Range.getClientRects()
   * - Percentage-based overlay underlines
   * - Smooth Apple frosted-glass hover bubble on mousemove
   */
  class PdfPaneController {
    constructor(pdfWin, readerCtrl) {
      this.win = pdfWin;
      this.doc = pdfWin.document;
      this.readerCtrl = readerCtrl;
      this.bridge = readerCtrl.bridge;

      this.destroyed = false;
      this.pageHitboxes = new Map();
      this.pageVersions = new Map();
      this.pageTextContentCache = new Map(); // pageNum -> { chars, items, styles, viewport }
      this.measureCtx = null;
      this.scanningPages = new Set();
      this.pendingPages = new Set();
      this.scanTimer = null;

      this.viewerObserver = null;
      this.themeObserver = null;
      this.bubbleEl = null;

      this.activeHit = null;
      this.isPointerOverBubble = false;
      this.isEditingBubble = false;
      this.hideTimer = null;
      this.rafPending = false;
      this.lastPointerEvent = null;

      this.boundListeners = [];
    }

    mount() {
      if (this.destroyed || !this.doc?.body) return;
      this.injectStyles();
      this.syncThemeClass();
      this.createBubble();
      this.attachListeners();
      this.observeViewer();
      this.scheduleAllVisiblePages();
    }

    injectStyles() {
      if (!this.doc?.head) return;
      if (this.doc.getElementById(STYLE_ELEMENT_ID)) return;
      const style = this.doc.createElement("style");
      style.id = STYLE_ELEMENT_ID;
      style.textContent = this.bridge.cssText;
      this.doc.head.appendChild(style);
    }

    syncThemeClass() {
      if (!this.win || !this.doc?.documentElement) return;
      const dark = detectDarkTheme(this.win, this.doc);
      this.doc.documentElement.classList.toggle("zhg-theme-dark", dark);
    }

    addDomListener(target, type, handler, options) {
      if (!target) return;
      target.addEventListener(type, handler, options);
      this.boundListeners.push({ target, type, handler, options });
    }

    createBubble() {
      const bubble = this.doc.createElement("div");
      bubble.className = "zhg-bubble";
      bubble.setAttribute("role", "tooltip");

      this.addDomListener(bubble, "mouseenter", () => {
        this.isPointerOverBubble = true;
        this.cancelHideTimer();
      });

      this.addDomListener(bubble, "mouseleave", () => {
        this.isPointerOverBubble = false;
        if (!this.isEditingBubble) {
          this.scheduleHideBubble(140);
        }
      });

      this.doc.body.appendChild(bubble);
      this.bubbleEl = bubble;
    }

    attachListeners() {
      this.addDomListener(
        this.doc,
        "mousemove",
        (evt) => {
          this.lastPointerEvent = evt;
          if (this.rafPending) return;
          this.rafPending = true;
          this.win.requestAnimationFrame(() => {
            this.rafPending = false;
            if (this.lastPointerEvent && !this.destroyed) {
              this.handlePointerMove(this.lastPointerEvent);
            }
          });
        },
        { passive: true }
      );

      this.addDomListener(this.doc, "mousedown", (evt) => {
        if (this.bubbleEl && !this.bubbleEl.contains(evt.target)) {
          this.hideBubbleImmediate();
        }
        this.readerCtrl.closeManagerPopover();
      });

      this.addDomListener(this.doc, "keydown", (evt) => {
        if (evt.key === "Escape") {
          this.hideBubbleImmediate();
        }
      });

      // PDF.js dispatches textlayerrendered on the document or via EventBus
      this.addDomListener(this.doc, "textlayerrendered", (evt) => {
        const pageNum = evt?.detail?.pageNumber;
        if (pageNum) {
          this.pageVersions.delete(pageNum);
          this.schedulePageScan(pageNum);
        } else {
          this.scheduleAllVisiblePages();
        }
      });

      const viewerContainer =
        this.doc.getElementById("viewerContainer") || this.win;
      this.addDomListener(
        viewerContainer,
        "scroll",
        () => {
          if (!this.isEditingBubble) {
            this.hideBubbleImmediate();
          }
          // Re-check newly virtualized pages after scrolling
          this.scheduleAllVisiblePages();
        },
        { passive: true }
      );

      this.addDomListener(this.win, "unload", () => {
        this.destroy();
      });
    }

    observeViewer() {
      const viewer = this.doc.getElementById("viewer") || this.doc.body;
      const WinMO = this.win.MutationObserver;
      if (!WinMO || !viewer) return;

      this.viewerObserver = new WinMO((mutations) => {
        let sawAny = false;
        for (const m of mutations) {
          const target = m.target;
          if (!target || target.nodeType !== 1) continue;
          if (target.closest?.(".zhg-overlay-layer, .zhg-bubble")) continue;

          const pageEl = target.closest?.(".page[data-page-number]");
          if (pageEl) {
            const pNum = Number(pageEl.getAttribute("data-page-number"));
            if (pNum) {
              this.pageVersions.delete(pNum);
              this.schedulePageScan(pNum);
              sawAny = true;
            }
          } else if (m.addedNodes && m.addedNodes.length > 0) {
            for (const node of m.addedNodes) {
              if (
                node &&
                node.nodeType === 1 &&
                (node.classList?.contains("textLayer") ||
                  node.classList?.contains("page") ||
                  node.querySelector?.(".textLayer, .page"))
              ) {
                sawAny = true;
              }
            }
          }
        }
        if (sawAny && this.pendingPages.size === 0) {
          this.scheduleAllVisiblePages();
        }
      });

      this.viewerObserver.observe(viewer, {
        childList: true,
        subtree: true,
      });

      this.themeObserver = new WinMO(() => {
        this.syncThemeClass();
      });
      this.themeObserver.observe(this.doc.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-color-scheme", "theme", "class", "style"],
      });
    }

    invalidateAndRescan(force = false) {
      if (this.destroyed) return;
      if (force) {
        this.pageVersions.clear();
      }
      this.syncThemeClass();
      this.scheduleAllVisiblePages();
    }

    schedulePageScan(pageNum) {
      this.pendingPages.add(pageNum);
      if (this.scanTimer !== null) return;
      this.scanTimer = this.win.setTimeout(() => {
        this.scanTimer = null;
        this.flushPendingScans();
      }, 90);
    }

    scheduleAllVisiblePages() {
      if (this.destroyed || !this.doc) return;
      const pages = this.doc.querySelectorAll(".page[data-page-number]");
      for (const pageEl of pages) {
        const pNum = Number(pageEl.getAttribute("data-page-number"));
        if (pNum) {
          this.pendingPages.add(pNum);
        }
      }
      if (this.pendingPages.size > 0 && this.scanTimer === null) {
        this.scanTimer = this.win.setTimeout(() => {
          this.scanTimer = null;
          this.flushPendingScans();
        }, 90);
      }
    }

    flushPendingScans() {
      if (this.destroyed || !this.doc) return;
      const toScan = Array.from(this.pendingPages);
      this.pendingPages.clear();

      for (const pageNum of toScan) {
        const pageEl = this.doc.querySelector(
          `.page[data-page-number="${pageNum}"]`
        );
        if (pageEl) {
          void this.scanPage(pageEl, pageNum);
        }
      }
    }

    getPdfViewerApp() {
      const candidates = [
        this.win?.wrappedJSObject,
        this.win,
        this.win?.parent?.wrappedJSObject,
        this.win?.parent,
      ];
      for (const c of candidates) {
        try {
          if (c?.PDFViewerApplication) {
            return c.PDFViewerApplication;
          }
        } catch {
          // Ignore Xray access error
        }
      }
      return null;
    }

    getMeasureContext() {
      if (this.measureCtx) return this.measureCtx;
      try {
        const canvas = this.doc?.createElement("canvas");
        if (canvas && typeof canvas.getContext === "function") {
          this.measureCtx = canvas.getContext("2d");
        }
      } catch {
        this.measureCtx = null;
      }
      return this.measureCtx;
    }

    /**
     * Extracts plain JS character boxes from Zotero's _pdfPages[i].chars or PDF.js item.chars
     * across Gecko Xray wrappers, supporting multiple internal Zotero/PDF.js char schemas.
     */
    extractNormalizedChars(rawChars, fallbackFontH = 10) {
      if (!rawChars || typeof rawChars.length !== "number" || rawChars.length === 0) {
        return null;
      }

      const toPlainRect = (r) => {
        if (!r) return null;
        if (typeof r.length === "number" && r.length >= 4) {
          const a = Number(r[0]);
          const b = Number(r[1]);
          const c = Number(r[2]);
          const d = Number(r[3]);
          if (
            Number.isFinite(a) &&
            Number.isFinite(b) &&
            Number.isFinite(c) &&
            Number.isFinite(d)
          ) {
            return [
              Math.min(a, c),
              Math.min(b, d),
              Math.max(a, c),
              Math.max(b, d),
            ];
          }
          return null;
        }
        if (typeof r === "object") {
          const x = Number(r.x ?? r.left);
          const y = Number(r.y ?? r.bottom);
          const w = Number(r.width);
          const h = Number(r.height);
          if (
            Number.isFinite(x) &&
            Number.isFinite(y) &&
            Number.isFinite(w) &&
            Number.isFinite(h) &&
            w > 0 &&
            h > 0
          ) {
            return [x, y, x + w, y + h];
          }
        }
        return null;
      };

      const out = [];
      let nonSpaceCount = 0;
      let validRectCount = 0;

      for (let i = 0; i < rawChars.length; i++) {
        const ch = rawChars[i];
        if (!ch) continue;
        const text = String(
          (typeof ch.u === "string" && ch.u.length > 0 ? ch.u : null) ??
            (typeof ch.c === "string" && ch.c.length > 0 ? ch.c : null) ??
            (typeof ch.unicode === "string" && ch.unicode.length > 0
              ? ch.unicode
              : null) ??
            (typeof ch.str === "string" ? ch.str : "")
        );
        if (!text) continue;

        let rect = toPlainRect(ch.rect || ch.r);
        const inlineRect = toPlainRect(ch.inlineRect);
        if (!rect && inlineRect) {
          rect = inlineRect;
        }
        if (
          !rect &&
          typeof ch.x === "number" &&
          typeof ch.y === "number" &&
          typeof (ch.width ?? ch.w) === "number"
        ) {
          const w = Number(ch.width ?? ch.w);
          const h = Number(ch.height ?? ch.h) || fallbackFontH;
          if (w > 0 && h > 0) {
            rect = [ch.x, ch.y, ch.x + w, ch.y + h];
          }
        }
        if (
          !rect &&
          ch.transform &&
          typeof ch.transform.length === "number" &&
          ch.transform.length >= 6 &&
          Number(ch.width) > 0
        ) {
          const tr = ch.transform;
          const fh =
            Math.abs(Number(ch.height) || 0) ||
            Math.hypot(Number(tr[2]) || 0, Number(tr[3]) || 0) ||
            fallbackFontH;
          const tx = Number(tr[4]) || 0;
          const ty = Number(tr[5]) || 0;
          rect = [tx, ty - fh * 0.18, tx + Number(ch.width), ty + fh * 0.85];
        }

        const isNonSpace = !/^\s+$/.test(text) && !ch.ignorable;
        if (isNonSpace) {
          nonSpaceCount++;
          if (rect && rect[2] > rect[0] && rect[3] > rect[1]) {
            validRectCount++;
          }
        }

        out.push({
          text,
          rect,
          inlineRect,
          spaceAfter: Boolean(ch.spaceAfter),
          lineBreakAfter: Boolean(ch.lineBreakAfter),
          ignorable: Boolean(ch.ignorable),
        });
      }

      if (nonSpaceCount === 0 || validRectCount < nonSpaceCount * 0.5) {
        return null;
      }
      return out;
    }

    /**
     * Reads Zotero's internal pre-computed per-character bounding boxes for a page
     * (the exact same char boxes Zotero uses for native PDF text selection/highlighting).
     */
    getZoteroInternalChars(pageNum) {
      const pageIdx = pageNum - 1;
      const candidates = [];
      try {
        const internal = this.readerCtrl.reader?._internalReader;
        if (internal) {
          for (const view of [
            internal._primaryView,
            internal._secondaryView,
            internal._lastView,
          ]) {
            if (!view) continue;
            if (view._iframeWindow === this.win || !view._iframeWindow) {
              candidates.unshift(view);
            } else {
              candidates.push(view);
            }
          }
        }
      } catch {
        // Ignore private property access issues
      }

      const pdfApp = this.getPdfViewerApp();
      if (pdfApp?.pdfViewer) {
        candidates.push(pdfApp.pdfViewer);
      }

      for (const src of candidates) {
        try {
          const raw = src?.wrappedJSObject || src;
          const pageObj =
            raw?._pdfPages?.[pageIdx] ||
            raw?._pages?.[pageIdx] ||
            raw?.getPageView?.(pageIdx) ||
            null;
          const rawChars = pageObj?.chars || pageObj?._chars || null;
          if (rawChars && rawChars.length > 0) {
            const normalized = this.extractNormalizedChars(rawChars);
            if (normalized) return normalized;
          }
        } catch {
          // Try next candidate
        }
      }
      return null;
    }

    /**
     * Fetches & caches exact Zotero per-character boxes + PDF.js getTextContent() + scale-1 viewport.
     */
    async getCachedPdfPageText(pageNum) {
      const cached = this.pageTextContentCache.get(pageNum);
      if (cached) {
        if (!cached.chars) {
          const lateChars = this.getZoteroInternalChars(pageNum);
          if (lateChars) {
            cached.chars = lateChars;
          }
        }
        return cached;
      }

      const pdfApp = this.getPdfViewerApp();
      if (!pdfApp) return null;

      try {
        const pageView =
          pdfApp.pdfViewer?.getPageView?.(pageNum - 1) ||
          pdfApp.pdfViewer?._pages?.[pageNum - 1] ||
          null;
        let pdfPage = pageView?.pdfPage || null;

        if (!pdfPage && pdfApp.pdfDocument?.getPage) {
          pdfPage = await pdfApp.pdfDocument.getPage(pageNum);
        }
        if (!pdfPage || typeof pdfPage.getTextContent !== "function") {
          return null;
        }

        // Clone option objects into the PDF iframe compartment so Gecko XrayWrappers do not
        // reject or hide includeChars / disableCombineTextItems from PDF.js!
        let textContent = null;
        try {
          textContent = await pdfPage.getTextContent(
            cloneIntoWindow(
              { includeChars: true, disableCombineTextItems: true },
              this.win
            )
          );
        } catch {
          try {
            textContent = await pdfPage.getTextContent(
              cloneIntoWindow({ disableCombineTextItems: true }, this.win)
            );
          } catch {
            textContent = await pdfPage.getTextContent();
          }
        }

        const rotation =
          typeof pageView?.rotation === "number"
            ? pageView.rotation
            : typeof pageView?.viewport?.rotation === "number"
              ? pageView.viewport.rotation
              : typeof pdfPage.rotate === "number"
                ? pdfPage.rotate
                : 0;

        let rawViewport = null;
        if (typeof pdfPage.getViewport === "function") {
          try {
            rawViewport = pdfPage.getViewport(
              cloneIntoWindow({ scale: 1, rotation }, this.win)
            );
          } catch {
            rawViewport = pageView?.viewport || null;
          }
        } else {
          rawViewport = pageView?.viewport || null;
        }

        const items = [];
        const rawItems = textContent?.items || [];
        const flattenedItemChars = [];

        for (let i = 0; i < rawItems.length; i++) {
          const it = rawItems[i];
          if (!it) continue;
          const tr = it.transform;
          const fontH =
            Math.abs(Number(it.height) || 0) ||
            (tr ? Math.hypot(Number(tr[2]) || 0, Number(tr[3]) || 0) : 0) ||
            10;

          if (it.chars && typeof it.chars.length === "number" && it.chars.length > 0) {
            for (let j = 0; j < it.chars.length; j++) {
              const c = it.chars[j];
              if (!c) continue;
              const isLastOfItem = j === it.chars.length - 1;
              flattenedItemChars.push({
                u: c.u,
                c: c.c,
                unicode: c.unicode,
                str: c.str,
                rect: c.rect,
                r: c.r,
                inlineRect: c.inlineRect,
                x: c.x,
                y: c.y,
                width: c.width,
                height: c.height || fontH,
                transform: c.transform,
                spaceAfter: Boolean(c.spaceAfter),
                lineBreakAfter: Boolean(
                  c.lineBreakAfter || (isLastOfItem && it.hasEOL)
                ),
                ignorable: Boolean(c.ignorable),
              });
            }
          }

          if (typeof it.str !== "string" || !it.str) continue;
          items.push({
            str: String(it.str),
            fontName: typeof it.fontName === "string" ? it.fontName : "",
            hasEOL: Boolean(it.hasEOL),
            transform: tr
              ? [
                  Number(tr[0]) || 0,
                  Number(tr[1]) || 0,
                  Number(tr[2]) || 0,
                  Number(tr[3]) || 0,
                  Number(tr[4]) || 0,
                  Number(tr[5]) || 0,
                ]
              : [1, 0, 0, 1, 0, 0],
            width: Number(it.width) || 0,
            height: Number(it.height) || 0,
          });
        }

        const styles = {};
        try {
          const rawStyles = textContent?.styles;
          if (rawStyles && typeof rawStyles === "object") {
            for (const key of Object.keys(rawStyles)) {
              const st = rawStyles[key];
              if (st && typeof st === "object") {
                styles[key] = {
                  fontFamily:
                    typeof st.fontFamily === "string" ? st.fontFamily : "serif",
                };
              }
            }
          }
        } catch {
          // Ignore style enumeration errors
        }

        let chars = this.getZoteroInternalChars(pageNum);
        if (!chars && textContent?.chars && textContent.chars.length > 0) {
          chars = this.extractNormalizedChars(textContent.chars);
        }
        if (!chars && flattenedItemChars.length > 0) {
          chars = this.extractNormalizedChars(flattenedItemChars);
        }

        let viewport = null;
        if (rawViewport) {
          const vpWidth = Number(rawViewport.width) || 0;
          const vpHeight = Number(rawViewport.height) || 0;

          // Safely extract viewBox & 6-number affine transform across Gecko XrayWrappers
          // (avoid Array.isArray which returns false for content-compartment Arrays!)
          const rawVb = rawViewport.viewBox;
          const viewBox =
            rawVb && typeof rawVb.length === "number" && rawVb.length >= 4
              ? [
                  Number(rawVb[0]) || 0,
                  Number(rawVb[1]) || 0,
                  Number(rawVb[2]) || 0,
                  Number(rawVb[3]) || 0,
                ]
              : undefined;

          const rawTr = rawViewport.transform;
          const transform =
            rawTr && typeof rawTr.length === "number" && rawTr.length >= 6
              ? [
                  Number(rawTr[0]) || 0,
                  Number(rawTr[1]) || 0,
                  Number(rawTr[2]) || 0,
                  Number(rawTr[3]) || 0,
                  Number(rawTr[4]) || 0,
                  Number(rawTr[5]) || 0,
                ]
              : null;

          // Pure Chrome-JS implementation of PDF.js PageViewport.convertToViewportRectangle:
          // zero cross-compartment calls, zero XrayWrapper permission errors, supports all rotations & CropBoxes!
          const convertToViewportRectangle = transform
            ? (r) => {
                const [a, b, c, d, e, f] = transform;
                const x1 = Number(r[0]) || 0;
                const y1 = Number(r[1]) || 0;
                const x2 = Number(r[2]) || 0;
                const y2 = Number(r[3]) || 0;
                return [
                  x1 * a + y1 * c + e,
                  x1 * b + y1 * d + f,
                  x2 * a + y2 * c + e,
                  x2 * b + y2 * d + f,
                ];
              }
            : typeof rawViewport.convertToViewportRectangle === "function"
              ? (r) => {
                  const res = rawViewport.convertToViewportRectangle(
                    cloneIntoWindow(
                      [
                        Number(r[0]) || 0,
                        Number(r[1]) || 0,
                        Number(r[2]) || 0,
                        Number(r[3]) || 0,
                      ],
                      this.win
                    )
                  );
                  return [
                    Number(res[0]) || 0,
                    Number(res[1]) || 0,
                    Number(res[2]) || 0,
                    Number(res[3]) || 0,
                  ];
                }
              : undefined;

          viewport = {
            width: vpWidth,
            height: vpHeight,
            viewBox,
            convertToViewportRectangle,
          };
        }

        if (!viewport || viewport.width <= 0 || viewport.height <= 0) {
          return null;
        }

        const payload = { chars, items, styles, viewport };
        this.pageTextContentCache.set(pageNum, payload);
        return payload;
      } catch (err) {
        Zotero.debug("[HoverGloss] getTextContent failed p" + pageNum + ": " + err);
        return null;
      }
    }

    /**
     * Scans a rendered page using (in strict alignment accuracy order):
     *   1. Zotero exact per-character PDF rects (_pdfPages[i].chars / getTextContent({ includeChars: true }))
     *   2. DOM .textLayer TreeWalker + Range.getClientRects() projected onto overlayRect
     *   3. PDF.js getTextContent() items sliced via Canvas 2D embedded-font measurement
     *   4. Exact Zotero annotation position rects as bonus coverage
     */
    async scanPage(pageEl, pageNum) {
      const gen = this.readerCtrl.glossaryGeneration;
      if (this.pageVersions.get(pageNum) === gen || this.scanningPages.has(pageNum)) {
        return;
      }

      const entries = this.readerCtrl.mergedEntries;
      let overlay = pageEl.querySelector(".zhg-overlay-layer");

      if (entries.length === 0) {
        if (overlay) overlay.replaceChildren();
        this.pageHitboxes.set(pageNum, []);
        this.pageVersions.set(pageNum, gen);
        return;
      }

      const pageRect = pageEl.getBoundingClientRect();
      if (pageRect.width < 10 || pageRect.height < 10) {
        return;
      }

      if (!overlay) {
        overlay = this.doc.createElement("div");
        overlay.className = "zhg-overlay-layer";
        pageEl.appendChild(overlay);
      }

      const overlayRect = overlay.getBoundingClientRect();
      const refRect =
        overlayRect.width > 10 && overlayRect.height > 10
          ? overlayRect
          : pageRect;
      const canvasEl = pageEl.querySelector(
        ".canvasWrapper > canvas, canvas, .canvasWrapper"
      );
      const canvasRect = canvasEl ? canvasEl.getBoundingClientRect() : refRect;

      // Remaps PDF canvas percentages onto exact .zhg-overlay-layer percentages
      // (eliminates any PDF.js .page border or padding offset to 0.00px)
      const remapCanvasToOverlay = (pctRect) => {
        if (
          !canvasRect ||
          canvasRect.width <= 10 ||
          canvasRect.height <= 10 ||
          refRect.width <= 10 ||
          refRect.height <= 10
        ) {
          return pctRect;
        }
        const pxLeft = canvasRect.left + (pctRect.xPct / 100) * canvasRect.width;
        const pxTop = canvasRect.top + (pctRect.yPct / 100) * canvasRect.height;
        const pxWidth = (pctRect.wPct / 100) * canvasRect.width;
        const pxHeight = (pctRect.hPct / 100) * canvasRect.height;
        return {
          xPct: ((pxLeft - refRect.left) / refRect.width) * 100,
          yPct: ((pxTop - refRect.top) / refRect.height) * 100,
          wPct: (pxWidth / refRect.width) * 100,
          hPct: (pxHeight / refRect.height) * 100,
        };
      };

      this.scanningPages.add(pageNum);
      try {
        let matchedItems = [];
        const pdfData = await this.getCachedPdfPageText(pageNum);
        if (this.destroyed || this.readerCtrl.glossaryGeneration !== gen) {
          return;
        }

        // Tier 1 (0.00px exact): Zotero's native per-character PDF bounding boxes
        try {
          if (
            pdfData &&
            pdfData.chars &&
            pdfData.chars.length > 0 &&
            typeof this.bridge.matcher.matchPdfChars === "function"
          ) {
            const charMatches = this.bridge.matcher.matchPdfChars(
              pdfData.chars,
              pdfData.viewport,
              entries
            );
            for (const m of charMatches) {
              matchedItems.push({
                ...m,
                pctRects: m.pctRects.map(remapCanvasToOverlay),
              });
            }
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] Tier 1 chars match error p" + pageNum + ": " + err);
        }

        // Tier 2: Unmerged PDF.js vector text items (disableCombineTextItems: true) + Canvas 2D
        // embedded-font measurement — strictly more accurate than CSS-scaled DOM .textLayer spans!
        try {
          if (matchedItems.length === 0 && pdfData && pdfData.items.length > 0) {
            const ctx = this.getMeasureContext();
            const stylesMap = pdfData.styles || {};
            const measureText = ctx
              ? (sub, seg) => {
                  const st = seg.fontName ? stylesMap[seg.fontName] : null;
                  const fallbackFamily = st?.fontFamily || "serif";
                  const fontSpec = seg.fontName
                    ? `16px "${seg.fontName}", ${fallbackFamily}`
                    : `16px ${fallbackFamily}`;
                  ctx.font = fontSpec;
                  return ctx.measureText(sub).width;
                }
              : undefined;

            const itemMatches = this.bridge.matcher.matchPdfTextContentItems(
              pdfData.items,
              pdfData.viewport,
              entries,
              measureText ? { measureText } : undefined
            );
            for (const m of itemMatches) {
              matchedItems.push({
                ...m,
                pctRects: m.pctRects.map(remapCanvasToOverlay),
              });
            }
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] Tier 2 items match error p" + pageNum + ": " + err);
        }

        // Tier 3: DOM .textLayer TreeWalker + Range.getClientRects() fallback
        try {
          if (matchedItems.length === 0) {
            const textLayer = pageEl.querySelector(".textLayer");
            if (textLayer) {
              const walker = this.doc.createTreeWalker(textLayer, SHOW_TEXT_FILTER);
              const segments = [];
              let prevRect = null;
              let node = walker.nextNode();

              while (node) {
                const text = node.nodeValue || "";
                if (text.length > 0 && node.parentElement) {
                  const rect = node.parentElement.getBoundingClientRect();
                  let sameLine = true;
                  let visualGap = 0;
                  if (prevRect && rect.width > 0 && rect.height > 0) {
                    const prevMidY = (prevRect.top + prevRect.bottom) / 2;
                    const curMidY = (rect.top + rect.bottom) / 2;
                    sameLine =
                      Math.abs(curMidY - prevMidY) <= Math.max(5, rect.height * 0.6);
                    visualGap = sameLine ? rect.left - prevRect.right : 0;
                  }
                  segments.push({ text, node, sameLine, visualGap });
                  if (rect.width > 0 && rect.height > 0) {
                    prevRect = rect;
                  }
                }
                node = walker.nextNode();
              }

              if (segments.length > 0) {
                const { text: streamText, charMap } =
                  this.bridge.matcher.buildPdfTextStream(segments);
                const domMatches = this.bridge.matcher.findPageTermMatches(
                  streamText,
                  entries
                );
                for (const match of domMatches) {
                  const coords = this.bridge.matcher.resolveStreamRange(
                    charMap,
                    match.start,
                    match.end
                  );
                  if (!coords) continue;
                  const startSeg = segments[coords.startSegIndex];
                  const endSeg = segments[coords.endSegIndex];
                  if (!startSeg?.node || !endSeg?.node) continue;

                  let rects = [];
                  try {
                    const range = this.doc.createRange();
                    range.setStart(startSeg.node, coords.startOffset);
                    range.setEnd(endSeg.node, coords.endOffset);
                    rects = mergeLineRects(range.getClientRects());
                  } catch {
                    continue;
                  }

                  const pctRects = [];
                  for (const r of rects) {
                    const xPct = ((r.left - refRect.left) / refRect.width) * 100;
                    const yPct = ((r.top - refRect.top) / refRect.height) * 100;
                    const wPct = ((r.right - r.left) / refRect.width) * 100;
                    const hPct = ((r.bottom - r.top) / refRect.height) * 100;
                    if (wPct > 0 && hPct > 0) {
                      pctRects.push({ xPct, yPct, wPct, hPct });
                    }
                  }
                  if (pctRects.length > 0) {
                    matchedItems.push({
                      key: match.key,
                      term: match.term,
                      translation: match.translation,
                      source: match.source,
                      pctRects,
                    });
                  }
                }
              }
            }
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] Tier 3 textLayer match error p" + pageNum + ": " + err);
        }

        // Tier 4: Also include exact saved Zotero highlight positions on this page
        try {
          const pageAnnRects = this.readerCtrl.getAnnotationRectsForPage(pageNum);
          if (pageAnnRects.length > 0) {
            const vp = pdfData?.viewport;
            if (vp && vp.width > 0 && vp.height > 0) {
              for (const ann of pageAnnRects) {
                const alreadyMatched = matchedItems.some(
                  (m) => m.key === ann.key
                );
                if (alreadyMatched) continue;
                const pctRects = [];
                for (const r of ann.rects) {
                  if (!Array.isArray(r) || r.length < 4) continue;
                  let x1, y1, x2, y2;
                  if (typeof vp.convertToViewportRectangle === "function") {
                    const vr = vp.convertToViewportRectangle(r);
                    x1 = Math.min(vr[0], vr[2]);
                    x2 = Math.max(vr[0], vr[2]);
                    y1 = Math.min(vr[1], vr[3]);
                    y2 = Math.max(vr[1], vr[3]);
                  } else {
                    const vb = vp.viewBox || [0, 0, vp.width, vp.height];
                    x1 = ((r[0] - vb[0]) / (vb[2] - vb[0])) * vp.width;
                    x2 = ((r[2] - vb[0]) / (vb[2] - vb[0])) * vp.width;
                    y1 = ((vb[3] - r[3]) / (vb[3] - vb[1])) * vp.height;
                    y2 = ((vb[3] - r[1]) / (vb[3] - vb[1])) * vp.height;
                  }
                  const wPct = ((x2 - x1) / vp.width) * 100;
                  const hPct = ((y2 - y1) / vp.height) * 100;
                  if (wPct > 0 && hPct > 0) {
                    pctRects.push(
                      remapCanvasToOverlay({
                        xPct: (x1 / vp.width) * 100,
                        yPct: (y1 / vp.height) * 100,
                        wPct,
                        hPct,
                      })
                    );
                  }
                }
                if (pctRects.length > 0) {
                  matchedItems.push({
                    key: ann.key,
                    term: ann.term,
                    translation: ann.translation,
                    source: ann.source,
                    pctRects,
                  });
                }
              }
            }
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] Tier 4 annotation match error p" + pageNum + ": " + err);
        }

        if (this.destroyed || !pageEl.isConnected) return;

        overlay.replaceChildren();

        const settings = this.bridge.storage.getSettings();
        const hitboxes = [];
        const frag = this.doc.createDocumentFragment();

        matchedItems.forEach((item, mIdx) => {
          const hitId = `p${pageNum}-m${mIdx}-${item.key}`;
          const markEls = [];
          const hideVisualLine =
            !settings.showUnderlines || item.source === "annotation";

          for (const r of item.pctRects) {
            const mark = this.doc.createElement("div");
            mark.className = hideVisualLine
              ? "zhg-mark zhg-mark--hidden"
              : "zhg-mark";
            mark.style.left = `${r.xPct.toFixed(3)}%`;
            mark.style.top = `${r.yPct.toFixed(3)}%`;
            mark.style.width = `${r.wPct.toFixed(3)}%`;
            mark.style.height = `${r.hPct.toFixed(3)}%`;
            frag.appendChild(mark);
            markEls.push(mark);
          }

          hitboxes.push({
            id: hitId,
            pageNum,
            key: item.key,
            term: item.term,
            translation: item.translation,
            source: item.source,
            pctRects: item.pctRects,
            markEls,
          });
        });

        overlay.appendChild(frag);
        this.pageHitboxes.set(pageNum, hitboxes);
        this.pageVersions.set(pageNum, gen);
      } finally {
        this.scanningPages.delete(pageNum);
      }
    }

    handlePointerMove(evt) {
      if (!this.doc || !this.bubbleEl) return;

      if (evt.buttons !== 0) {
        this.hideBubbleImmediate();
        return;
      }
      const sel = this.win.getSelection?.();
      if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
        this.hideBubbleImmediate();
        return;
      }
      if (this.readerCtrl.isManagerOpen()) {
        return;
      }
      if (this.isPointerOverBubble || this.isEditingBubble) {
        return;
      }

      const rawTarget = evt.target;
      const targetEl =
        rawTarget && rawTarget.nodeType === 1
          ? rawTarget
          : rawTarget?.parentElement;
      const pageEl = targetEl?.closest?.(".page[data-page-number]");
      if (!pageEl) {
        this.scheduleHideBubble(140);
        return;
      }

      const pageNum = Number(pageEl.getAttribute("data-page-number"));
      // Lazy-scan on first hover if page rendered right before our observer ticked
      if (this.pageVersions.get(pageNum) !== this.readerCtrl.glossaryGeneration) {
        void this.scanPage(pageEl, pageNum);
      }

      const hitboxes = this.pageHitboxes.get(pageNum);
      if (!hitboxes || hitboxes.length === 0) {
        this.scheduleHideBubble(140);
        return;
      }

      const overlayEl = pageEl.querySelector(".zhg-overlay-layer");
      const refRect = (overlayEl || pageEl).getBoundingClientRect();
      if (refRect.width <= 0 || refRect.height <= 0) return;

      const xPct = ((evt.clientX - refRect.left) / refRect.width) * 100;
      const yPct = ((evt.clientY - refRect.top) / refRect.height) * 100;
      const padXPct = (3 / refRect.width) * 100;
      const padYPct = (3 / refRect.height) * 100;

      let matchedHit = null;
      let matchedRect = null;

      for (const hit of hitboxes) {
        for (const r of hit.pctRects) {
          if (
            xPct >= r.xPct - padXPct &&
            xPct <= r.xPct + r.wPct + padXPct &&
            yPct >= r.yPct - padYPct &&
            yPct <= r.yPct + r.hPct + padYPct
          ) {
            matchedHit = hit;
            matchedRect = r;
            break;
          }
        }
        if (matchedHit) break;
      }

      if (!matchedHit || !matchedRect) {
        this.scheduleHideBubble(140);
        return;
      }

      this.cancelHideTimer();

      const liveAnchor = {
        left: refRect.left + (matchedRect.xPct / 100) * refRect.width,
        top: refRect.top + (matchedRect.yPct / 100) * refRect.height,
        width: (matchedRect.wPct / 100) * refRect.width,
        height: (matchedRect.hPct / 100) * refRect.height,
      };
      liveAnchor.right = liveAnchor.left + liveAnchor.width;
      liveAnchor.bottom = liveAnchor.top + liveAnchor.height;

      if (this.activeHit && this.activeHit.id === matchedHit.id) {
        return;
      }

      this.showBubble(matchedHit, liveAnchor);
    }

    setActiveMarks(hit) {
      if (this.activeHit) {
        for (const m of this.activeHit.markEls) {
          m.classList.remove("is-active");
        }
      }
      this.activeHit = hit;
      if (hit) {
        for (const m of hit.markEls) {
          m.classList.add("is-active");
        }
      }
    }

    showBubble(hit, anchorRect) {
      if (!this.bubbleEl) return;
      this.isEditingBubble = false;
      this.setActiveMarks(hit);

      const bubble = this.bubbleEl;
      bubble.classList.remove("is-editing");
      bubble.replaceChildren();

      const main = this.doc.createElement("div");
      main.className = "zhg-bubble-main";

      const content = this.doc.createElement("div");
      content.className = "zhg-bubble-content";

      const zhEl = this.doc.createElement("div");
      zhEl.className = "zhg-bubble-zh";
      zhEl.textContent = hit.translation;
      content.appendChild(zhEl);

      main.appendChild(content);

      const actions = this.doc.createElement("div");
      actions.className = "zhg-bubble-actions";

      const editBtn = this.doc.createElement("button");
      editBtn.type = "button";
      editBtn.className = "zhg-icon-btn";
      editBtn.title = "修改翻译";
      editBtn.textContent = "✎";
      editBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.enterBubbleEditMode(hit, anchorRect);
      });
      actions.appendChild(editBtn);

      if (hit.source === "saved") {
        const delBtn = this.doc.createElement("button");
        delBtn.type = "button";
        delBtn.className = "zhg-icon-btn zhg-icon-btn--danger";
        delBtn.title = "删除已保存的气泡";
        delBtn.textContent = "×";
        delBtn.addEventListener("click", (evt) => {
          evt.stopPropagation();
          const paperKey = this.readerCtrl.resolvePaperKey();
          this.hideBubbleImmediate();
          void this.bridge.storage
            .deleteTerm(paperKey, hit.key, this.readerCtrl.reader?.itemID)
            .then(() => {
              void this.readerCtrl.refreshGlossaryAndRescan(true);
            });
        });
        actions.appendChild(delBtn);
      }

      main.appendChild(actions);
      bubble.appendChild(main);

      this.positionBubble(anchorRect);
      bubble.classList.add("is-visible");
    }

    enterBubbleEditMode(hit, anchorRect) {
      if (!this.bubbleEl) return;
      this.isEditingBubble = true;
      this.cancelHideTimer();

      const bubble = this.bubbleEl;
      bubble.classList.add("is-editing");
      bubble.replaceChildren();

      const meta = this.doc.createElement("div");
      meta.className = "zhg-bubble-meta";
      meta.textContent = hit.term;
      bubble.appendChild(meta);

      const row = this.doc.createElement("div");
      row.className = "zhg-bubble-edit-row";

      const input = this.doc.createElement("input");
      input.type = "text";
      input.className = "zhg-bubble-input";
      input.value = hit.translation;

      const saveBtn = this.doc.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "zhg-pill-btn zhg-pill-btn--primary";
      saveBtn.textContent = "保存";

      const commit = async () => {
        const nextZh = input.value.trim();
        if (!nextZh) return;
        const paperKey = this.readerCtrl.resolvePaperKey();
        await this.bridge.storage.saveTerm(
          paperKey,
          hit.term,
          nextZh,
          this.readerCtrl.reader?.itemID
        );
        this.isEditingBubble = false;
        this.hideBubbleImmediate();
        await this.readerCtrl.refreshGlossaryAndRescan(true);
      };

      saveBtn.addEventListener("click", () => void commit());
      input.addEventListener("keydown", (evt) => {
        evt.stopPropagation();
        if (evt.key === "Enter" && !evt.isComposing) {
          evt.preventDefault();
          void commit();
        } else if (evt.key === "Escape") {
          evt.preventDefault();
          this.isEditingBubble = false;
          this.hideBubbleImmediate();
        }
      });

      row.appendChild(input);
      row.appendChild(saveBtn);
      bubble.appendChild(row);

      this.positionBubble(anchorRect);
      this.win.setTimeout(() => {
        input.focus();
        input.select();
      }, 15);
    }

    positionBubble(anchorRect) {
      if (!this.bubbleEl || !this.win) return;
      const bubble = this.bubbleEl;
      bubble.classList.remove("is-below");

      const tipRect = bubble.getBoundingClientRect();
      const margin = 10;
      const anchorCenterX = anchorRect.left + anchorRect.width / 2;

      let left = anchorCenterX - tipRect.width / 2;
      left = Math.max(
        margin,
        Math.min(this.win.innerWidth - tipRect.width - margin, left)
      );

      let top = anchorRect.top - tipRect.height - 6;
      if (top < margin) {
        top = anchorRect.bottom + 6;
        bubble.classList.add("is-below");
      }

      const arrowOffset = Math.max(
        10,
        Math.min(tipRect.width - 10, anchorCenterX - left)
      );
      bubble.style.setProperty("--zhg-arrow-x", `${Math.round(arrowOffset)}px`);
      bubble.style.left = `${Math.round(left)}px`;
      bubble.style.top = `${Math.round(top)}px`;
    }

    cancelHideTimer() {
      if (this.hideTimer !== null && this.win) {
        this.win.clearTimeout(this.hideTimer);
        this.hideTimer = null;
      }
    }

    scheduleHideBubble(delayMs) {
      if (this.hideTimer !== null || !this.win) return;
      this.hideTimer = this.win.setTimeout(() => {
        this.hideTimer = null;
        if (!this.isPointerOverBubble && !this.isEditingBubble) {
          this.hideBubbleImmediate();
        }
      }, delayMs);
    }

    hideBubbleImmediate() {
      this.cancelHideTimer();
      this.isPointerOverBubble = false;
      this.isEditingBubble = false;
      this.setActiveMarks(null);
      if (this.bubbleEl) {
        this.bubbleEl.classList.remove("is-visible");
        this.bubbleEl.classList.remove("is-editing");
      }
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.hideBubbleImmediate();

      if (this.scanTimer !== null && this.win) {
        this.win.clearTimeout(this.scanTimer);
        this.scanTimer = null;
      }
      if (this.viewerObserver) {
        this.viewerObserver.disconnect();
        this.viewerObserver = null;
      }
      if (this.themeObserver) {
        this.themeObserver.disconnect();
        this.themeObserver = null;
      }
      for (const item of this.boundListeners) {
        try {
          item.target.removeEventListener(item.type, item.handler, item.options);
        } catch {
          // Ignore detached targets
        }
      }
      this.boundListeners = [];

      try {
        this.bubbleEl?.remove();
        this.doc?.getElementById(STYLE_ELEMENT_ID)?.remove();
        this.doc
          ?.querySelectorAll(".zhg-overlay-layer")
          .forEach((el) => el.remove());
      } catch {
        // Ignore dead iframe documents
      }

      this.bubbleEl = null;
      this.pageHitboxes.clear();
      this.pageVersions.clear();
      this.pageTextContentCache.clear();
      this.scanningPages.clear();
      this.pendingPages.clear();
      this.readerCtrl.pdfPanes.delete(this.win);
    }
  }

  /**
   * Controls the outer Zotero Reader UI shell (toolbar button, glossary popover,
   * selection popup styles) and discovers all nested PDF.js iframe panes inside it.
   */
  class ReaderController {
    constructor(reader, bridge) {
      this.reader = reader;
      this.bridge = bridge;
      this.outerWin = null;
      this.outerDoc = null;
      this.paperKey = null;

      this.destroyed = false;
      this.mounted = false;
      this.glossaryGeneration = 0;
      this.mergedEntries = [];
      this.annotationRectsByPage = new Map(); // 1-based pageNum -> Array<{ key, term, translation, source, rects }>

      this.pdfPanes = new Map(); // innerPdfWindow -> PdfPaneController
      this.outerObserver = null;
      this.outerThemeObserver = null;
      this.managerEl = null;
      this.toolbarBadgeEl = null;
      this.toolbarBtnEl = null;
      this.sidebarTabBtnEl = null;
      this.sidebarTabBadgeEl = null;
      this.sidebarPanelEl = null;
      this.sidebarHostEl = null;
      this.sidebarTabBarEl = null;
      this.sidebarResizeObserver = null;
      this.sidebarAttrObserver = null;
      this.sidebarSearchValue = "";
      this.isSidebarTabActive = false;
      this.boundListeners = [];
    }

    resolvePaperKey() {
      if (this.paperKey) return this.paperKey;
      try {
        if (this.reader?.itemID) {
          const item = Zotero.Items.get(this.reader.itemID);
          if (item && item.key) {
            this.paperKey = item.key;
            return this.paperKey;
          }
          this.paperKey = String(this.reader.itemID);
          return this.paperKey;
        }
      } catch {
        // Fallback below
      }
      return null;
    }

    async ensureMounted() {
      if (this.destroyed) return false;
      const win = this.reader?._iframeWindow;
      const doc = win?.document;
      if (!win || !doc || !doc.body) return false;

      if (!this.mounted || this.outerDoc !== doc) {
        if (this.mounted && this.outerDoc !== doc) {
          this.cleanupOuterDom();
        }
        this.outerWin = win;
        this.outerDoc = doc;
        this.mounted = true;

        this.injectOuterStyles();
        this.syncOuterThemeClass();
        this.createManagerPopover();
        this.attachOuterListeners();
        this.observeOuterForPdfFrames();

        await this.refreshGlossaryAndRescan(true);
      }

      // Discover any inner PDF.js iframes and mount left sidebar tab immediately & after load delays
      this.discoverAndAttachPdfPanes();
      this.ensureLeftSidebarTab();
      this.outerWin.setTimeout(() => {
        this.discoverAndAttachPdfPanes();
        this.ensureLeftSidebarTab();
      }, 250);
      this.outerWin.setTimeout(() => {
        this.discoverAndAttachPdfPanes();
        this.ensureLeftSidebarTab();
      }, 900);
      return true;
    }

    injectOuterStyles() {
      if (!this.outerDoc?.head) return;
      if (this.outerDoc.getElementById(STYLE_ELEMENT_ID)) return;
      const style = this.outerDoc.createElement("style");
      style.id = STYLE_ELEMENT_ID;
      style.textContent = this.bridge.cssText;
      this.outerDoc.head.appendChild(style);
    }

    syncOuterThemeClass() {
      if (!this.outerWin || !this.outerDoc?.documentElement) return;
      const dark = detectDarkTheme(this.outerWin, this.outerDoc);
      this.outerDoc.documentElement.classList.toggle("zhg-theme-dark", dark);
    }

    addOuterListener(target, type, handler, options) {
      if (!target) return;
      target.addEventListener(type, handler, options);
      this.boundListeners.push({ target, type, handler, options });
    }

    createManagerPopover() {
      const panel = this.outerDoc.createElement("div");
      panel.className = "zhg-manager zhg-hidden";
      this.outerDoc.body.appendChild(panel);
      this.managerEl = panel;
    }

    isManagerOpen() {
      return Boolean(
        this.managerEl && !this.managerEl.classList.contains("zhg-hidden")
      );
    }

    closeManagerPopover() {
      this.managerEl?.classList.add("zhg-hidden");
    }

    attachOuterListeners() {
      this.addOuterListener(this.outerDoc, "mousedown", (evt) => {
        if (
          this.managerEl &&
          !this.managerEl.classList.contains("zhg-hidden") &&
          !this.managerEl.contains(evt.target) &&
          (!this.toolbarBtnEl || !this.toolbarBtnEl.contains(evt.target))
        ) {
          this.managerEl.classList.add("zhg-hidden");
        }
      });

      this.addOuterListener(this.outerDoc, "keydown", (evt) => {
        if (evt.key === "Escape") {
          this.closeManagerPopover();
        }
      });

      this.addOuterListener(this.outerWin, "resize", () => {
        if (this.isSidebarTabActive) {
          this.syncSidebarPanelBounds();
        }
      });

      this.addOuterListener(this.outerWin, "unload", () => {
        this.destroy();
      });
    }

    observeOuterForPdfFrames() {
      const WinMO = this.outerWin?.MutationObserver;
      if (!WinMO || !this.outerDoc?.body) return;

      this.outerObserver = new WinMO((mutations) => {
        let shouldCheckFrames = false;
        let shouldCheckSidebar = false;
        let sidebarBoundsDirty = false;
        for (const m of mutations) {
          if (m.addedNodes && m.addedNodes.length > 0) {
            for (const node of m.addedNodes) {
              if (!node || node.nodeType !== 1) continue;
              if (node.closest?.(".zhg-sidebar-panel, .zhg-manager")) continue;
              if (
                node.tagName?.toLowerCase() === "iframe" ||
                node.querySelector?.("iframe, .page, .textLayer")
              ) {
                shouldCheckFrames = true;
              }
              if (!this.sidebarTabBtnEl || !this.sidebarTabBtnEl.isConnected) {
                shouldCheckSidebar = true;
              } else if (this.isSidebarTabActive) {
                sidebarBoundsDirty = true;
              }
            }
          }
          if (
            this.isSidebarTabActive &&
            m.removedNodes &&
            m.removedNodes.length > 0
          ) {
            sidebarBoundsDirty = true;
          }
        }
        if (shouldCheckFrames) {
          this.discoverAndAttachPdfPanes();
        }
        if (shouldCheckSidebar) {
          this.ensureLeftSidebarTab();
        }
        if (sidebarBoundsDirty && this.isSidebarTabActive) {
          this.syncSidebarPanelBounds();
        }
      });

      this.outerObserver.observe(this.outerDoc.body, {
        childList: true,
        subtree: true,
      });

      this.outerThemeObserver = new WinMO(() => {
        this.syncOuterThemeClass();
      });
      this.outerThemeObserver.observe(this.outerDoc.documentElement, {
        attributes: true,
        attributeFilter: ["data-theme", "data-color-scheme", "theme", "class", "style"],
      });
    }

    /**
     * Locates ALL active PDF.js document windows inside this Zotero Reader:
     * 1. Nested iframes via internal reader views (_primaryView / _secondaryView)
     * 2. Nested <iframe> elements inside outerDoc (works across Zotero 7, 8, 9, 10, 11)
     * 3. Fallback: outerWin itself if Zotero renders .page directly without a nested iframe
     */
    discoverAndAttachPdfPanes() {
      if (this.destroyed || !this.outerDoc) return;

      const candidateWins = new Set();

      // 1. Zotero internal primary, secondary & last PDF views
      try {
        const internal = this.reader?._internalReader;
        if (internal?._primaryView?._iframeWindow) {
          candidateWins.add(internal._primaryView._iframeWindow);
        }
        if (internal?._secondaryView?._iframeWindow) {
          candidateWins.add(internal._secondaryView._iframeWindow);
        }
        if (internal?._lastView?._iframeWindow) {
          candidateWins.add(internal._lastView._iframeWindow);
        }
      } catch {
        // Ignore if private property path differs
      }

      // 2. Recursively scan nested <iframe> elements inside outer reader document (up to depth 3)
      const walkFrames = (doc, depth) => {
        if (!doc || depth > 3) return;
        try {
          const iframes = doc.querySelectorAll("iframe");
          for (const frame of iframes) {
            const cw = frame.contentWindow;
            if (cw) {
              candidateWins.add(cw);
              if (!frame.dataset.zhgLoadHooked) {
                frame.dataset.zhgLoadHooked = "1";
                frame.addEventListener("load", () => {
                  if (!this.destroyed) {
                    this.discoverAndAttachPdfPanes();
                  }
                });
              }
              if (cw.document) {
                walkFrames(cw.document, depth + 1);
              }
            }
          }
        } catch {
          // Ignore inaccessible frames
        }
      };
      walkFrames(this.outerDoc, 0);

      // 3. Fallback: if outerDoc itself directly hosts PDF.js #viewer / .page
      if (
        this.outerDoc.querySelector("#viewer, .page[data-page-number]") &&
        this.outerWin
      ) {
        candidateWins.add(this.outerWin);
      }

      // Attach a PdfPaneController to each discovered PDF.js window
      for (const pdfWin of candidateWins) {
        try {
          const pdfDoc = pdfWin.document;
          if (!pdfDoc || !pdfDoc.body) continue;
          const isPdfViewer = Boolean(
            pdfDoc.getElementById("viewer") ||
              pdfDoc.getElementById("viewerContainer") ||
              pdfDoc.querySelector(".page[data-page-number], .textLayer")
          );
          if (!isPdfViewer) continue;

          if (!this.pdfPanes.has(pdfWin)) {
            const pane = new PdfPaneController(pdfWin, this);
            this.pdfPanes.set(pdfWin, pane);
            pane.mount();
          }
        } catch {
          // Ignore cross-origin or unloading iframes
        }
      }
    }

    getAnnotationRectsForPage(pageNum) {
      return this.annotationRectsByPage.get(pageNum) || [];
    }

    buildMergedEntries() {
      const paperKey = this.resolvePaperKey();
      const savedMap = this.bridge.storage.getPaperTerms(paperKey);
      const settings = this.bridge.storage.getSettings();
      const entries = [];
      const seenKeys = new Set();
      this.annotationRectsByPage.clear();

      for (const [key, rec] of Object.entries(savedMap)) {
        if (rec && rec.term && rec.translation) {
          seenKeys.add(key);
          entries.push({
            key,
            term: rec.term,
            translation: rec.translation,
            source: "saved",
          });
        }
      }

      if (settings.includeAnnotationComments && this.reader?.itemID) {
        try {
          const item = Zotero.Items.get(this.reader.itemID);
          if (item && typeof item.getAnnotations === "function") {
            const annotations = item.getAnnotations();
            for (const ann of annotations) {
              const rawText = this.bridge.matcher.normalizeTermText(
                ann.annotationText || ""
              );
              const comment =
                typeof this.bridge.matcher.cleanTranslationText === "function"
                  ? this.bridge.matcher.cleanTranslationText(
                      String(ann.annotationComment || "")
                    )
                  : String(ann.annotationComment || "").trim();
              if (!rawText || !comment) continue;
              const key = this.bridge.matcher.normalizeTermKey(rawText);

              // Record exact PDF position rects for Tier 3 fallback
              try {
                const pos =
                  typeof ann.annotationPosition === "string"
                    ? JSON.parse(ann.annotationPosition)
                    : ann.annotationPosition;
                if (
                  pos &&
                  typeof pos.pageIndex === "number" &&
                  Array.isArray(pos.rects) &&
                  pos.rects.length > 0
                ) {
                  const pNum = pos.pageIndex + 1;
                  if (!this.annotationRectsByPage.has(pNum)) {
                    this.annotationRectsByPage.set(pNum, []);
                  }
                  this.annotationRectsByPage.get(pNum).push({
                    key,
                    term: rawText,
                    translation: savedMap[key]?.translation || comment,
                    source: savedMap[key] ? "saved" : "annotation",
                    rects: pos.rects,
                  });
                }
              } catch {
                // Ignore malformed annotation positions
              }

              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              entries.push({
                key,
                term: rawText,
                translation: comment,
                source: "annotation",
              });
            }
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] Annotation sync skipped: " + err);
        }
      }

      return entries;
    }

    async refreshGlossaryAndRescan(force = false, reloadFromNote = false) {
      if (this.destroyed) return;
      const paperKey = this.resolvePaperKey();
      if (paperKey) {
        await this.bridge.storage.loadPaper(
          paperKey,
          this.reader?.itemID,
          reloadFromNote
        );
      } else {
        await this.bridge.storage.load();
      }
      this.mergedEntries = this.buildMergedEntries();
      this.glossaryGeneration++;

      this.updateToolbarBadge();
      if (this.isManagerOpen()) {
        this.renderManagerContents();
      }
      this.ensureLeftSidebarTab();
      if (this.isSidebarTabActive) {
        this.renderSidebarPanelContents();
      }

      this.discoverAndAttachPdfPanes();
      for (const pane of this.pdfPanes.values()) {
        pane.invalidateAndRescan(force);
      }
    }

    updateToolbarBadge() {
      const paperKey = this.resolvePaperKey();
      const savedCount = Object.keys(
        this.bridge.storage.getPaperTerms(paperKey)
      ).length;
      if (this.toolbarBadgeEl) {
        this.toolbarBadgeEl.textContent = String(savedCount);
      }
      if (this.sidebarTabBadgeEl) {
        this.sidebarTabBadgeEl.textContent =
          savedCount > 0 ? String(savedCount) : "";
        this.sidebarTabBadgeEl.classList.toggle("zhg-hidden", savedCount === 0);
      }
    }

    /**
     * Locates Zotero's left PDF sidebar tab strip (Thumbnails / Annotations / Outline / Bookmarks)
     * using both known selectors and resilient geometric matching, then appends a 5th "气泡" tab.
     */
    findLeftSidebarContainers() {
      if (!this.outerDoc) return null;

      // Climb past compact header/tab wrappers to find the full-height left sidebar column
      const findFullSidebarHost = (startEl) => {
        let bestHost = startEl;
        let cur = startEl.parentElement;
        while (
          cur &&
          cur !== this.outerDoc.body &&
          cur !== this.outerDoc.documentElement
        ) {
          const cRect = cur.getBoundingClientRect();
          if (
            cRect.width >= 80 &&
            cRect.width <= 540 &&
            cRect.height >= 200 &&
            cRect.left <= 24
          ) {
            bestHost = cur;
            cur = cur.parentElement;
          } else if (
            cRect.height < 200 &&
            cRect.width <= 540 &&
            cRect.left <= 24
          ) {
            // Skip intermediate header wrappers (e.g. .sidebar-header) to reach the full sidebar
            cur = cur.parentElement;
          } else {
            break;
          }
        }
        return bestHost;
      };

      // 1. Direct selector probes for Zotero reader sidebar tab strip
      const directTabBar = this.outerDoc.querySelector(
        ".sidebar .tabs, .sidebar-tabs, #sidebarView .tabs, [class*='sidebar'] [role='tablist']"
      );
      if (directTabBar) {
        const host = findFullSidebarHost(directTabBar);
        if (host) {
          return { sidebarEl: host, tabBarEl: directTabBar };
        }
      }

      // 2. Resilient geometric discovery:
      // Find a container on the left side (below main toolbar) holding 2–5 small square icon tab buttons
      const candidates = new Map(); // parentEl -> buttons[]
      const buttons = this.outerDoc.querySelectorAll("button, [role='tab']");

      for (const btn of buttons) {
        if (btn.classList?.contains("zhg-sidebar-tab-btn")) continue;
        if (btn.closest?.(".zhg-sidebar-panel, .zhg-manager, .zhg-save-bar")) {
          continue;
        }
        const rect = btn.getBoundingClientRect();
        // Left sidebar tab strip sits below the top main toolbar (~34px) and on the left (< 340px)
        if (
          rect.width >= 18 &&
          rect.width <= 48 &&
          rect.height >= 18 &&
          rect.height <= 42 &&
          rect.left >= 0 &&
          rect.left < 340 &&
          rect.top >= 30 &&
          rect.top <= 130
        ) {
          const parent = btn.parentElement;
          if (!parent) continue;
          if (!candidates.has(parent)) {
            candidates.set(parent, []);
          }
          candidates.get(parent).push(btn);
        }
      }

      let best = null;
      let bestScore = -1;

      for (const [parent, btns] of candidates.entries()) {
        if (btns.length < 2 || btns.length > 6) continue;
        const pRect = parent.getBoundingClientRect();
        // Exclude full-width main reader toolbar
        if (pRect.width > 460 || pRect.width < 60) continue;

        const sidebarEl = findFullSidebarHost(parent);
        const sRect = sidebarEl.getBoundingClientRect();
        if (sRect.height < 200 || sRect.width > 540) continue;

        // Higher score for the top-most tab bar inside the left sidebar (3–4 tabs)
        const topDist = Math.abs(pRect.top - sRect.top);
        const score = btns.length * 10 - topDist * 0.2;
        if (score > bestScore) {
          bestScore = score;
          best = { sidebarEl, tabBarEl: parent };
        }
      }

      return best;
    }

    ensureLeftSidebarTab() {
      if (this.destroyed || !this.outerDoc) return;
      if (
        this.sidebarTabBtnEl &&
        this.sidebarTabBtnEl.isConnected &&
        this.sidebarPanelEl &&
        this.sidebarPanelEl.isConnected
      ) {
        this.updateToolbarBadge();
        return;
      }

      const found = this.findLeftSidebarContainers();
      if (!found) return;

      const { sidebarEl, tabBarEl } = found;
      this.sidebarHostEl = sidebarEl;
      this.sidebarTabBarEl = tabBarEl;

      // Ensure host sidebar establishes a positioning context for our non-invasive overlay panel
      const computedPos = this.outerWin.getComputedStyle(sidebarEl).position;
      if (!computedPos || computedPos === "static") {
        sidebarEl.style.position = "relative";
      }

      // Build native-styled 5th sidebar tab button with minimalist speech-bubble SVG icon
      const tabBtn = this.outerDoc.createElement("button");
      tabBtn.type = "button";
      tabBtn.className = "zhg-sidebar-tab-btn";
      tabBtn.title = "气泡词表（查看与删除本篇悬停气泡）";
      tabBtn.setAttribute("aria-label", "气泡词表");

      const svgNS = "http://www.w3.org/2000/svg";
      const svg = this.outerDoc.createElementNS(svgNS, "svg");
      svg.setAttribute("viewBox", "0 0 20 20");
      svg.setAttribute("width", "16");
      svg.setAttribute("height", "16");
      svg.setAttribute("fill", "none");
      svg.setAttribute("stroke", "currentColor");
      svg.setAttribute("stroke-width", "1.5");
      svg.setAttribute("stroke-linecap", "round");
      svg.setAttribute("stroke-linejoin", "round");

      const bubblePath = this.outerDoc.createElementNS(svgNS, "path");
      bubblePath.setAttribute(
        "d",
        "M4.5 4.25h11A2.25 2.25 0 0 1 17.75 6.5v6A2.25 2.25 0 0 1 15.5 14.75h-4.1L10 17l-1.4-2.25H4.5A2.25 2.25 0 0 1 2.25 12.5v-6A2.25 2.25 0 0 1 4.5 4.25Z"
      );
      const line1 = this.outerDoc.createElementNS(svgNS, "path");
      line1.setAttribute("d", "M6.5 8.5h7");
      const line2 = this.outerDoc.createElementNS(svgNS, "path");
      line2.setAttribute("d", "M6.5 11.2h4.2");
      svg.appendChild(bubblePath);
      svg.appendChild(line1);
      svg.appendChild(line2);
      tabBtn.appendChild(svg);

      const badge = this.outerDoc.createElement("span");
      badge.className = "zhg-sidebar-tab-badge zhg-hidden";
      tabBtn.appendChild(badge);

      this.sidebarTabBtnEl = tabBtn;
      this.sidebarTabBadgeEl = badge;

      tabBtn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        this.setSidebarTabActive(!this.isSidebarTabActive);
      });

      // Clicking any native sibling tab (Thumbnails / Annotations / Outline / Bookmarks)
      // cleanly closes our Bubbles panel without disturbing React state.
      // Use capture phase so React stopPropagation on native buttons cannot block us.
      if (!tabBarEl.dataset.zhgTabHooked) {
        tabBarEl.dataset.zhgTabHooked = "1";
        this.addOuterListener(
          tabBarEl,
          "click",
          (evt) => {
            const clickedBtn = evt.target?.closest?.("button, [role='tab']");
            if (clickedBtn && clickedBtn !== this.sidebarTabBtnEl) {
              this.setSidebarTabActive(false);
            }
          },
          true
        );
      }

      tabBarEl.appendChild(tabBtn);

      // Mount left sidebar Bubbles panel on outerDoc.body with fixed geometry synced to the sidebar,
      // guaranteeing it is never clipped by a narrow header wrapper or hidden behind React panes.
      if (!this.sidebarPanelEl || !this.sidebarPanelEl.isConnected) {
        const panel = this.outerDoc.createElement("div");
        panel.className = "zhg-sidebar-panel zhg-hidden";
        this.outerDoc.body.appendChild(panel);
        this.sidebarPanelEl = panel;
      }

      // Keep panel dimensions synced if the user resizes or collapses the left sidebar
      if (this.sidebarResizeObserver) {
        this.sidebarResizeObserver.disconnect();
        this.sidebarResizeObserver = null;
      }
      const WinRO = this.outerWin?.ResizeObserver;
      if (WinRO) {
        this.sidebarResizeObserver = new WinRO(() => {
          if (this.isSidebarTabActive) {
            this.syncSidebarPanelBounds();
          }
        });
        this.sidebarResizeObserver.observe(sidebarEl);
        if (tabBarEl !== sidebarEl) {
          this.sidebarResizeObserver.observe(tabBarEl);
        }
      }

      // Also detect style/class collapse (e.g. display:none, hidden, transform slide-out) on sidebar
      if (this.sidebarAttrObserver) {
        this.sidebarAttrObserver.disconnect();
        this.sidebarAttrObserver = null;
      }
      const WinMO = this.outerWin?.MutationObserver;
      if (WinMO) {
        this.sidebarAttrObserver = new WinMO(() => {
          if (this.isSidebarTabActive) {
            this.syncSidebarPanelBounds();
          }
        });
        this.sidebarAttrObserver.observe(sidebarEl, {
          attributes: true,
          attributeFilter: ["class", "style", "hidden", "aria-hidden"],
        });
      }

      this.updateToolbarBadge();
    }

    syncSidebarPanelBounds() {
      if (!this.sidebarPanelEl || !this.sidebarTabBarEl || !this.outerWin) {
        return;
      }
      if (
        !this.sidebarTabBarEl.isConnected ||
        !this.sidebarTabBtnEl?.isConnected
      ) {
        this.setSidebarTabActive(false);
        return;
      }

      const barStyle = this.outerWin.getComputedStyle(this.sidebarTabBarEl);
      if (barStyle.display === "none" || barStyle.visibility === "hidden") {
        this.setSidebarTabActive(false);
        return;
      }

      const barRect = this.sidebarTabBarEl.getBoundingClientRect();
      // Left sidebar was collapsed, hidden, or slid off-screen by user
      if (barRect.width < 40 || barRect.height === 0 || barRect.right <= 20) {
        this.setSidebarTabActive(false);
        return;
      }

      const hostRect = this.sidebarHostEl?.isConnected
        ? this.sidebarHostEl.getBoundingClientRect()
        : barRect;

      // Determine the exact sidebar column horizontal bounds
      const useHostWidth =
        hostRect.width >= barRect.width && hostRect.width <= 580;
      const left = Math.round(useHostWidth ? hostRect.left : barRect.left);
      const width = Math.round(useHostWidth ? hostRect.width : barRect.width);

      // Align top flush with the bottom of the tab header strip (not cutting into tab icons)
      let headerBottom = barRect.bottom;
      const barParent = this.sidebarTabBarEl.parentElement;
      if (
        barParent &&
        barParent !== this.sidebarHostEl &&
        barParent !== this.outerDoc?.body
      ) {
        const bpRect = barParent.getBoundingClientRect();
        if (bpRect.height > 0 && bpRect.height <= 64 && bpRect.bottom >= barRect.bottom) {
          headerBottom = bpRect.bottom;
        }
      }

      const top = Math.round(headerBottom);
      const bottomEdge =
        hostRect.height > 200 ? hostRect.bottom : this.outerWin.innerHeight;
      const height = Math.max(120, Math.round(bottomEdge - top));

      this.sidebarPanelEl.style.left = `${left}px`;
      this.sidebarPanelEl.style.top = `${top}px`;
      this.sidebarPanelEl.style.width = `${width}px`;
      this.sidebarPanelEl.style.height = `${height}px`;
    }

    setSidebarTabActive(active) {
      this.isSidebarTabActive = Boolean(active);
      if (this.sidebarTabBtnEl) {
        this.sidebarTabBtnEl.classList.toggle(
          "is-active",
          this.isSidebarTabActive
        );
      }
      // Visually suppress native active state on the 4 sibling tabs while our 5th Bubbles tab is active
      if (this.sidebarTabBarEl) {
        this.sidebarTabBarEl.classList.toggle(
          "zhg-sidebar-override-active",
          this.isSidebarTabActive
        );
      }
      if (!this.sidebarPanelEl) return;

      if (this.isSidebarTabActive) {
        this.syncOuterThemeClass();
        this.syncSidebarPanelBounds();
        this.renderSidebarPanelContents();
        this.sidebarPanelEl.classList.remove("zhg-hidden");
      } else {
        this.sidebarPanelEl.classList.add("zhg-hidden");
      }
    }

    renderSidebarPanelContents() {
      const panel = this.sidebarPanelEl;
      if (!panel || !this.outerDoc) return;
      panel.replaceChildren();

      const paperKey = this.resolvePaperKey();
      const savedMap = this.bridge.storage.getPaperTerms(paperKey);
      const settings = this.bridge.storage.getSettings();
      const savedEntries = Object.entries(savedMap).sort(
        ([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0)
      );

      // Header row
      const head = this.outerDoc.createElement("div");
      head.className = "zhg-sb-head";

      const title = this.outerDoc.createElement("span");
      title.className = "zhg-sb-title";
      title.textContent = `悬停气泡 (${savedEntries.length})`;
      head.appendChild(title);

      const headBtns = this.outerDoc.createElement("div");
      headBtns.className = "zhg-sb-head-btns";

      const copyBtn = this.outerDoc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "zhg-sb-mini-btn";
      copyBtn.textContent = "复制";
      copyBtn.title = "复制本篇词表为 Markdown 表格";
      copyBtn.addEventListener("click", () => {
        const md = this.bridge.storage.exportPaperAsMarkdown(paperKey);
        try {
          this.outerWin.navigator.clipboard.writeText(md);
          copyBtn.textContent = "已复制";
          this.outerWin.setTimeout(() => {
            copyBtn.textContent = "复制";
          }, 1200);
        } catch {
          // Ignore clipboard errors
        }
      });
      headBtns.appendChild(copyBtn);

      if (savedEntries.length > 0) {
        let confirmClear = false;
        const clearBtn = this.outerDoc.createElement("button");
        clearBtn.type = "button";
        clearBtn.className = "zhg-sb-mini-btn zhg-sb-mini-btn--danger";
        clearBtn.textContent = "清空";
        clearBtn.title = "清空本篇所有已保存的气泡";
        clearBtn.addEventListener("click", () => {
          if (!confirmClear) {
            confirmClear = true;
            clearBtn.textContent = "确认清空?";
            this.outerWin.setTimeout(() => {
              confirmClear = false;
              if (clearBtn.isConnected) clearBtn.textContent = "清空";
            }, 3000);
            return;
          }
          void (async () => {
            await this.bridge.storage.clearPaper(paperKey, this.reader?.itemID);
            await this.refreshGlossaryAndRescan(true);
          })();
        });
        headBtns.appendChild(clearBtn);
      }

      head.appendChild(headBtns);
      panel.appendChild(head);

      // Compact search input
      const search = this.outerDoc.createElement("input");
      search.type = "search";
      search.className = "zhg-sb-search";
      search.placeholder = "搜索英文词或中文释义...";
      search.value = this.sidebarSearchValue;
      panel.appendChild(search);

      // Compact toggles
      const toggles = this.outerDoc.createElement("div");
      toggles.className = "zhg-sb-toggles";

      const makeToggle = (labelText, checked, onChange) => {
        const lbl = this.outerDoc.createElement("label");
        lbl.className = "zhg-sb-toggle-row";
        const span = this.outerDoc.createElement("span");
        span.textContent = labelText;
        const cb = this.outerDoc.createElement("input");
        cb.type = "checkbox";
        cb.checked = checked;
        cb.addEventListener("change", () => onChange(cb.checked));
        lbl.appendChild(span);
        lbl.appendChild(cb);
        return lbl;
      };

      toggles.appendChild(
        makeToggle("显示下划线", Boolean(settings.showUnderlines), (val) => {
          void this.bridge.storage
            .updateSettings({ showUnderlines: val })
            .then(() => this.bridge.refreshAllReaders());
        })
      );

      toggles.appendChild(
        makeToggle(
          "高亮批注弹气泡",
          Boolean(settings.includeAnnotationComments),
          (val) => {
            void this.bridge.storage
              .updateSettings({ includeAnnotationComments: val })
              .then(() => this.bridge.refreshAllReaders());
          }
        )
      );

      panel.appendChild(toggles);

      // Scrollable list of all saved bubbles in this PDF
      const list = this.outerDoc.createElement("div");
      list.className = "zhg-sb-list";
      panel.appendChild(list);

      const renderList = () => {
        list.replaceChildren();
        const q = this.sidebarSearchValue.trim().toLowerCase();
        const filtered = savedEntries.filter(
          ([, rec]) =>
            !q ||
            rec.term.toLowerCase().includes(q) ||
            rec.translation.toLowerCase().includes(q)
        );

        if (filtered.length === 0) {
          const empty = this.outerDoc.createElement("div");
          empty.className = "zhg-sb-empty";
          empty.textContent =
            savedEntries.length === 0
              ? "还没有保存的气泡。划选英文单词后点击「保存气泡」即可显示在这里。"
              : "没有匹配的词条。";
          list.appendChild(empty);
          return;
        }

        for (const [key, rec] of filtered) {
          const card = this.outerDoc.createElement("div");
          card.className = "zhg-sb-card";

          const body = this.outerDoc.createElement("div");
          body.className = "zhg-sb-card-body";

          const zhEl = this.outerDoc.createElement("div");
          zhEl.className = "zhg-sb-card-zh";
          zhEl.textContent = rec.translation;
          body.appendChild(zhEl);

          const enEl = this.outerDoc.createElement("div");
          enEl.className = "zhg-sb-card-en";
          enEl.textContent = rec.term;
          body.appendChild(enEl);

          card.appendChild(body);

          const actions = this.outerDoc.createElement("div");
          actions.className = "zhg-sb-card-actions";

          const editBtn = this.outerDoc.createElement("button");
          editBtn.type = "button";
          editBtn.className = "zhg-icon-btn";
          editBtn.title = "修改中文释义";
          editBtn.textContent = "✎";
          editBtn.addEventListener("click", (evt) => {
            evt.stopPropagation();
            if (body.querySelector("input")) return;
            const input = this.outerDoc.createElement("input");
            input.type = "text";
            input.className = "zhg-sb-inline-input";
            input.value = rec.translation;
            zhEl.replaceWith(input);
            input.focus();
            input.select();

            let done = false;
            const finish = async (save) => {
              if (done) return;
              done = true;
              const nextVal = input.value.trim();
              if (save && nextVal && nextVal !== rec.translation) {
                await this.bridge.storage.saveTerm(
                  paperKey,
                  rec.term,
                  nextVal,
                  this.reader?.itemID
                );
                await this.refreshGlossaryAndRescan(true);
              } else {
                this.renderSidebarPanelContents();
              }
            };

            input.addEventListener("keydown", (e) => {
              e.stopPropagation();
              if (e.key === "Enter" && !e.isComposing) {
                e.preventDefault();
                void finish(true);
              } else if (e.key === "Escape") {
                e.preventDefault();
                void finish(false);
              }
            });
            input.addEventListener("blur", () => void finish(true));
          });
          actions.appendChild(editBtn);

          const delBtn = this.outerDoc.createElement("button");
          delBtn.type = "button";
          delBtn.className = "zhg-icon-btn zhg-icon-btn--danger";
          delBtn.title = "删除该气泡";
          delBtn.textContent = "×";
          delBtn.addEventListener("click", (evt) => {
            evt.stopPropagation();
            void this.bridge.storage
              .deleteTerm(paperKey, key, this.reader?.itemID)
              .then(() => {
                void this.refreshGlossaryAndRescan(true);
              });
          });
          actions.appendChild(delBtn);

          card.appendChild(actions);
          list.appendChild(card);
        }
      };

      search.addEventListener("input", () => {
        this.sidebarSearchValue = search.value;
        renderList();
      });

      renderList();
    }

    mountToolbarButton(appendFn, doc) {
      if (this.toolbarBtnEl && this.toolbarBtnEl.isConnected) {
        return;
      }

      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "zhg-toolbar-btn";
      btn.title = "Hover Gloss · 管理本篇悬停气泡词表";

      const label = doc.createElement("span");
      label.textContent = "气泡词表";
      btn.appendChild(label);

      const badge = doc.createElement("span");
      badge.className = "zhg-toolbar-badge";
      badge.textContent = "0";
      btn.appendChild(badge);

      this.toolbarBtnEl = btn;
      this.toolbarBadgeEl = badge;

      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        void this.ensureMounted().then(() => {
          this.toggleManagerPopover(btn);
        });
      });

      appendFn(btn);
      this.updateToolbarBadge();
    }

    toggleManagerPopover(anchorBtn) {
      if (!this.managerEl || !this.outerWin) return;
      const isHidden = this.managerEl.classList.contains("zhg-hidden");
      if (!isHidden) {
        this.managerEl.classList.add("zhg-hidden");
        return;
      }

      for (const pane of this.pdfPanes.values()) {
        pane.hideBubbleImmediate();
      }

      this.syncOuterThemeClass();
      this.renderManagerContents();
      this.managerEl.classList.remove("zhg-hidden");

      const rect = anchorBtn.getBoundingClientRect();
      const panelWidth = 316;
      const left = Math.max(
        10,
        Math.min(
          this.outerWin.innerWidth - panelWidth - 10,
          rect.right - panelWidth
        )
      );
      this.managerEl.style.left = `${Math.round(left)}px`;
      this.managerEl.style.top = `${Math.round(rect.bottom + 8)}px`;
    }

    renderManagerContents() {
      const panel = this.managerEl;
      if (!panel || !this.outerDoc) return;
      panel.replaceChildren();

      const paperKey = this.resolvePaperKey();
      const savedMap = this.bridge.storage.getPaperTerms(paperKey);
      const settings = this.bridge.storage.getSettings();

      const head = this.outerDoc.createElement("div");
      head.className = "zhg-manager-head";

      const title = this.outerDoc.createElement("span");
      title.className = "zhg-manager-title";
      let totalHits = 0;
      for (const pane of this.pdfPanes.values()) {
        for (const hits of pane.pageHitboxes.values()) {
          totalHits += hits.length;
        }
      }
      title.textContent = `本篇气泡词表 (${Object.keys(savedMap).length} 词 · 命中 ${totalHits} 处)`;
      head.appendChild(title);

      const copyBtn = this.outerDoc.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "zhg-pill-btn zhg-pill-btn--ghost";
      copyBtn.textContent = "复制词表";
      copyBtn.addEventListener("click", () => {
        const md = this.bridge.storage.exportPaperAsMarkdown(paperKey);
        try {
          this.outerWin.navigator.clipboard.writeText(md);
          copyBtn.textContent = "已复制 ✓";
          this.outerWin.setTimeout(() => {
            copyBtn.textContent = "复制词表";
          }, 1400);
        } catch {
          // Ignore clipboard errors
        }
      });
      head.appendChild(copyBtn);
      panel.appendChild(head);

      const toggles = this.outerDoc.createElement("div");
      toggles.className = "zhg-manager-toggles";

      const makeToggle = (labelText, checked, onChange) => {
        const row = this.outerDoc.createElement("label");
        row.className = "zhg-toggle-row";
        const span = this.outerDoc.createElement("span");
        span.textContent = labelText;
        const cb = this.outerDoc.createElement("input");
        cb.type = "checkbox";
        cb.checked = checked;
        cb.addEventListener("change", () => onChange(cb.checked));
        row.appendChild(span);
        row.appendChild(cb);
        return row;
      };

      toggles.appendChild(
        makeToggle(
          "已保存词显示极细下划线",
          Boolean(settings.showUnderlines),
          (val) => {
            void this.bridge.storage
              .updateSettings({ showUnderlines: val })
              .then(() => this.bridge.refreshAllReaders());
          }
        )
      );

      toggles.appendChild(
        makeToggle(
          "已有高亮批注也支持悬停气泡",
          Boolean(settings.includeAnnotationComments),
          (val) => {
            void this.bridge.storage
              .updateSettings({ includeAnnotationComments: val })
              .then(() => this.bridge.refreshAllReaders());
          }
        )
      );

      panel.appendChild(toggles);

      const search = this.outerDoc.createElement("input");
      search.type = "search";
      search.className = "zhg-manager-search";
      search.placeholder = "搜索英文术语或中文释义...";
      panel.appendChild(search);

      const list = this.outerDoc.createElement("div");
      list.className = "zhg-manager-list";
      panel.appendChild(list);

      const renderItems = () => {
        list.replaceChildren();
        const q = search.value.trim().toLowerCase();
        const entries = Object.entries(savedMap)
          .filter(
            ([, rec]) =>
              !q ||
              rec.term.toLowerCase().includes(q) ||
              rec.translation.toLowerCase().includes(q)
          )
          .sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0));

        if (entries.length === 0) {
          const empty = this.outerDoc.createElement("div");
          empty.className = "zhg-manager-empty";
          empty.textContent =
            "尚未保存任何词条。划选 PDF 中的英文词句，在弹窗中点击「保存气泡」即可全篇悬停生效。";
          list.appendChild(empty);
          return;
        }

        for (const [key, rec] of entries) {
          const item = this.outerDoc.createElement("div");
          item.className = "zhg-manager-item";

          const textBox = this.outerDoc.createElement("div");
          textBox.className = "zhg-manager-item-text";

          const termEl = this.outerDoc.createElement("div");
          termEl.className = "zhg-manager-term";
          termEl.textContent = rec.term;
          textBox.appendChild(termEl);

          const zhEl = this.outerDoc.createElement("div");
          zhEl.className = "zhg-manager-zh";
          zhEl.textContent = rec.translation;
          textBox.appendChild(zhEl);

          item.appendChild(textBox);

          const delBtn = this.outerDoc.createElement("button");
          delBtn.type = "button";
          delBtn.className = "zhg-icon-btn zhg-icon-btn--danger";
          delBtn.title = "删除";
          delBtn.textContent = "×";
          delBtn.addEventListener("click", () => {
            void this.bridge.storage
              .deleteTerm(paperKey, key, this.reader?.itemID)
              .then(() => {
                void this.refreshGlossaryAndRescan(true);
              });
          });
          item.appendChild(delBtn);

          list.appendChild(item);
        }
      };

      search.addEventListener("input", renderItems);
      renderItems();
    }

    cleanupOuterDom() {
      for (const pane of Array.from(this.pdfPanes.values())) {
        pane.destroy();
      }
      this.pdfPanes.clear();

      if (this.outerObserver) {
        this.outerObserver.disconnect();
        this.outerObserver = null;
      }
      if (this.outerThemeObserver) {
        this.outerThemeObserver.disconnect();
        this.outerThemeObserver = null;
      }
      if (this.sidebarResizeObserver) {
        this.sidebarResizeObserver.disconnect();
        this.sidebarResizeObserver = null;
      }
      if (this.sidebarAttrObserver) {
        this.sidebarAttrObserver.disconnect();
        this.sidebarAttrObserver = null;
      }
      if (this.sidebarTabBarEl) {
        this.sidebarTabBarEl.classList.remove("zhg-sidebar-override-active");
      }
      for (const item of this.boundListeners) {
        try {
          item.target.removeEventListener(item.type, item.handler, item.options);
        } catch {
          // Ignore detached targets
        }
      }
      this.boundListeners = [];

      try {
        this.managerEl?.remove();
        this.toolbarBtnEl?.remove();
        this.sidebarTabBtnEl?.remove();
        this.sidebarPanelEl?.remove();
        this.outerDoc?.getElementById(STYLE_ELEMENT_ID)?.remove();
      } catch {
        // Ignore dead documents
      }

      this.managerEl = null;
      this.toolbarBtnEl = null;
      this.toolbarBadgeEl = null;
      this.sidebarTabBtnEl = null;
      this.sidebarTabBadgeEl = null;
      this.sidebarPanelEl = null;
      this.sidebarHostEl = null;
      this.sidebarTabBarEl = null;
      this.isSidebarTabActive = false;
      this.mounted = false;
    }

    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      this.cleanupOuterDom();
      this.bridge.controllers.delete(this.reader);
    }
  }

  /**
   * Top-level bridge hooking Zotero 7–11 Reader events and syncing Translate for Zotero.
   */
  class HoverGlossBridge {
    constructor(pluginId, matcher, storage, cssText) {
      this.pluginId = pluginId;
      this.matcher = matcher;
      this.storage = storage;
      this.cssText = cssText;
      this.controllers = new Map();
      this.notifierID = null;

      this.onRenderSelectionPopup = this.handleRenderSelectionPopup.bind(this);
      this.onRenderToolbar = this.handleRenderToolbar.bind(this);
    }

    async init() {
      await this.storage.load();

      Zotero.Reader.registerEventListener(
        "renderTextSelectionPopup",
        this.onRenderSelectionPopup,
        this.pluginId
      );

      Zotero.Reader.registerEventListener(
        "renderToolbar",
        this.onRenderToolbar,
        this.pluginId
      );

      this.notifierID = Zotero.Notifier.registerObserver(
        {
          notify: (event, type, ids) => {
            if (type === "tab" && (event === "add" || event === "select")) {
              for (const tabId of ids) {
                try {
                  const reader = Zotero.Reader?.getByTabID?.(tabId);
                  if (reader) {
                    this.attachToReader(reader);
                  }
                } catch {
                  // Ignore non-reader tabs
                }
              }
              return;
            }
            if (type !== "item") return;
            if (event !== "add" && event !== "modify" && event !== "delete") {
              return;
            }
            for (const ctrl of this.controllers.values()) {
              if (!ctrl.reader?.itemID) continue;
              const parentItem = this.storage.resolveParentItem(
                ctrl.reader.itemID
              );
              let annotationChanged = false;
              let externalNoteChanged = false;

              for (const id of ids) {
                if (this.storage.isSelfSavingNote(id)) continue;
                try {
                  const it = Zotero.Items.get(id);
                  if (!it) {
                    // Deleted note might belong to this paper's cached Hover Gloss note
                    if (event === "delete" && this.storage.isManagedNote(id)) {
                      externalNoteChanged = true;
                    }
                    continue;
                  }
                  if (
                    it.isAnnotation?.() &&
                    it.parentItemID === ctrl.reader.itemID
                  ) {
                    annotationChanged = true;
                  } else if (
                    it.isNote?.() &&
                    parentItem &&
                    it.parentItemID === parentItem.id &&
                    this.storage.isManagedNote(id)
                  ) {
                    externalNoteChanged = true;
                  }
                } catch {
                  // Ignore inaccessible items
                }
              }

              if (annotationChanged || externalNoteChanged) {
                void ctrl.refreshGlossaryAndRescan(true, externalNoteChanged);
              }
            }
          },
        },
        ["tab", "item"],
        "hover-gloss-observer"
      );

      const existingReaders = Zotero.Reader?._readers || [];
      for (const reader of existingReaders) {
        this.attachToReader(reader);
      }
    }

    attachToReader(reader) {
      if (!reader) return null;
      let ctrl = this.controllers.get(reader);
      if (!ctrl) {
        ctrl = new ReaderController(reader, this);
        this.controllers.set(reader, ctrl);
      }
      if (
        reader._initPromise &&
        typeof reader._initPromise.then === "function"
      ) {
        void reader._initPromise.then(() => {
          if (!ctrl.destroyed) {
            void ctrl.ensureMounted();
          }
        });
      }
      void ctrl.ensureMounted();
      return ctrl;
    }

    refreshAllReaders() {
      for (const ctrl of this.controllers.values()) {
        void ctrl.refreshGlossaryAndRescan(true);
      }
    }

    handleRenderToolbar(event) {
      const { reader, doc, append } = event;
      if (!reader || !doc || typeof append !== "function") return;
      const ctrl = this.attachToReader(reader);
      if (ctrl) {
        ctrl.mountToolbarButton(append, doc);
      }
    }

    handleRenderSelectionPopup(event) {
      const { reader, doc, params, append } = event;
      if (!reader || !doc) return;

      const ctrl = this.attachToReader(reader);
      const selectedText = this.matcher.normalizeTermText(
        params?.annotation?.text || params?.text || ""
      );
      if (!selectedText || selectedText.length > 600) return;

      const paperKey = ctrl?.resolvePaperKey();
      const existing = paperKey
        ? this.storage.getTerm(paperKey, selectedText)
        : null;

      const bar = doc.createElement("div");
      bar.className = "zhg-save-bar";

      const input = doc.createElement("input");
      input.type = "text";
      input.className = "zhg-save-input";
      input.placeholder = existing
        ? existing.translation
        : "等待 Translate for Zotero 译文，或直接输入...";
      if (existing) {
        input.value = existing.translation;
      }

      let userTouchedInput = false;
      input.addEventListener("input", () => {
        userTouchedInput = true;
      });
      input.addEventListener("mousedown", (e) => e.stopPropagation());
      input.addEventListener("click", (e) => e.stopPropagation());

      const saveBtn = doc.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = existing
        ? "zhg-pill-btn zhg-pill-btn--saved"
        : "zhg-pill-btn zhg-pill-btn--primary";
      saveBtn.textContent = existing ? "更新气泡" : "保存气泡";

      let delBtn = null;
      if (existing) {
        delBtn = doc.createElement("button");
        delBtn.type = "button";
        delBtn.className = "zhg-pill-btn zhg-pill-btn--danger";
        delBtn.title = "删除该词的悬停气泡";
        delBtn.textContent = "删";
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          if (!paperKey) return;
          void this.storage
            .deleteTerm(paperKey, selectedText, reader?.itemID)
            .then(() => {
              input.value = "";
              saveBtn.className = "zhg-pill-btn zhg-pill-btn--primary";
              saveBtn.textContent = "保存气泡";
              delBtn?.remove();
              void ctrl?.refreshGlossaryAndRescan(true);
            });
        });
      }

      const resolvePopupRoot = () => {
        try {
          const ownerDoc = bar.ownerDocument || doc;
          const direct = bar.closest?.(
            ".selection-popup, .popup, [class*='popup' i]"
          );

          // Climb ancestors up to the outermost floating popup card (width <= 600, height <= 700)
          // so sibling plugin slots (e.g. Translate for Zotero) are ALWAYS included regardless of class names.
          let bestCard = direct || bar.parentElement || null;
          let cur = bar.parentElement;
          let depth = 0;
          while (
            cur &&
            cur !== ownerDoc.body &&
            cur !== ownerDoc.documentElement &&
            depth < 12
          ) {
            if (
              cur.id === "viewer" ||
              cur.id === "viewerContainer" ||
              cur.classList?.contains("reader")
            ) {
              break;
            }
            const hasControl = Array.from(
              cur.querySelectorAll?.(
                "textarea, [contenteditable='true'], [contenteditable='']"
              ) || []
            ).some((el) => !bar.contains(el));
            if (hasControl) {
              bestCard = cur;
              break;
            }
            const rect = cur.getBoundingClientRect?.();
            if (
              rect &&
              rect.width >= 100 &&
              rect.width <= 620 &&
              rect.height >= 40 &&
              rect.height <= 720
            ) {
              bestCard = cur;
            }
            cur = cur.parentElement;
            depth++;
          }
          return bestCard;
        } catch {
          return bar.parentElement || null;
        }
      };

      const cleanOutput = (val) =>
        typeof this.matcher.cleanTranslationText === "function"
          ? this.matcher.cleanTranslationText(val)
          : String(val || "").trim();

      const commitSave = async () => {
        if (!input.value.trim()) {
          const live = extractTranslateForZoteroText(
            resolvePopupRoot(),
            bar,
            reader,
            selectedText,
            this.matcher,
            bar.ownerDocument || doc
          );
          if (live) {
            input.value = cleanOutput(live);
          }
        }
        const translation = cleanOutput(input.value);
        if (!translation || !paperKey) {
          input.focus();
          return;
        }
        input.value = translation;
        await this.storage.saveTerm(
          paperKey,
          selectedText,
          translation,
          reader?.itemID
        );
        saveBtn.className = "zhg-pill-btn zhg-pill-btn--saved";
        saveBtn.textContent = "已保存 ✓";
        await ctrl?.refreshGlossaryAndRescan(true);
      };

      saveBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        void commitSave();
      });

      input.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Enter" && !e.isComposing) {
          e.preventDefault();
          void commitSave();
        }
      });

      bar.appendChild(input);
      bar.appendChild(saveBtn);
      if (delBtn) bar.appendChild(delBtn);

      if (typeof append === "function") {
        append(bar);
      } else if (event.target && typeof event.target.appendChild === "function") {
        event.target.appendChild(bar);
      } else {
        return;
      }

      // Always prefer Zotero's privileged Chrome main window for timers & MutationObserver
      // so Gecko cross-compartment / XrayWrapper restrictions on reader iframes can never abort polling.
      const mainWin =
        typeof Zotero.getMainWindow === "function"
          ? Zotero.getMainWindow()
          : null;
      const timerWin =
        mainWin && typeof mainWin.setInterval === "function"
          ? mainWin
          : doc.defaultView || reader._iframeWindow || globalThis;
      if (!timerWin || typeof timerWin.setInterval !== "function") return;

      let popupObserver = null;
      let pollId = null;
      let stopTimeout = null;
      let wasConnected = false;
      let disconnectedTicks = 0;

      const stopWatching = () => {
        if (popupObserver) {
          try {
            popupObserver.disconnect();
          } catch {
            // Ignore
          }
          popupObserver = null;
        }
        if (pollId !== null) {
          try {
            timerWin.clearInterval(pollId);
          } catch {
            // Ignore
          }
          pollId = null;
        }
        if (stopTimeout !== null) {
          try {
            timerWin.clearTimeout(stopTimeout);
          } catch {
            // Ignore
          }
          stopTimeout = null;
        }
      };

      const bindTranslatorControls = (rootNode) => {
        if (!rootNode) return;
        try {
          const controls = rootNode.querySelectorAll?.(
            "textarea, [contenteditable='true'], [contenteditable='']"
          );
          if (!controls) return;
          for (let i = 0; i < controls.length; i++) {
            const el = controls[i];
            if (!el || bar.contains(el)) continue;
            if (el.dataset?.zhgSyncBound === "1") continue;
            if (el.dataset) el.dataset.zhgSyncBound = "1";
            const syncFromEl = () => tryFillFromTranslator();
            el.addEventListener("input", syncFromEl);
            el.addEventListener("change", syncFromEl);
          }
        } catch {
          // Ignore binding errors on restricted nodes
        }
      };

      const tryFillFromTranslator = () => {
        try {
          if (bar.isConnected) {
            wasConnected = true;
            disconnectedTicks = 0;
          } else if (wasConnected) {
            disconnectedTicks++;
            if (disconnectedTicks >= 6) {
              stopWatching();
            }
            return;
          }

          if (userTouchedInput || existing) return;

          const rootNode = resolvePopupRoot();
          bindTranslatorControls(rootNode);

          const found = extractTranslateForZoteroText(
            rootNode,
            bar,
            reader,
            selectedText,
            this.matcher,
            bar.ownerDocument || doc
          );
          if (found) {
            const cleaned = cleanOutput(found);
            if (cleaned && cleaned !== input.value) {
              input.value = cleaned;
            }
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] popup live sync error: " + err);
        }
      };

      const attachPopupObserver = () => {
        try {
          const rootNode = resolvePopupRoot();
          bindTranslatorControls(rootNode);
          const MO =
            mainWin?.MutationObserver ||
            doc.defaultView?.MutationObserver ||
            reader._iframeWindow?.MutationObserver ||
            globalThis.MutationObserver;
          if (rootNode && MO && !popupObserver) {
            popupObserver = new MO(() => tryFillFromTranslator());
            popupObserver.observe(rootNode, {
              childList: true,
              subtree: true,
              characterData: true,
              attributes: true,
            });
          }
        } catch (err) {
          Zotero.debug("[HoverGloss] popup observer skipped: " + err);
        }
      };

      // Also sync immediately when user hovers or focuses the save bar
      bar.addEventListener("mouseenter", () => {
        if (!userTouchedInput && !existing) {
          tryFillFromTranslator();
        }
      });
      input.addEventListener("focus", () => {
        if (!input.value.trim() && !existing) {
          tryFillFromTranslator();
        }
      });

      // Start privileged Chrome-window polling FIRST so nothing in MutationObserver can ever block it
      pollId = timerWin.setInterval(() => {
        if (bar.isConnected && !popupObserver) attachPopupObserver();
        tryFillFromTranslator();
      }, 120);
      stopTimeout = timerWin.setTimeout(stopWatching, 30000);
      timerWin.setTimeout(() => {
        attachPopupObserver();
        tryFillFromTranslator();
      }, 30);
      timerWin.setTimeout(() => {
        attachPopupObserver();
        tryFillFromTranslator();
      }, 180);
      attachPopupObserver();
      tryFillFromTranslator();
    }

    destroy() {
      try {
        Zotero.Reader.unregisterEventListener(
          "renderTextSelectionPopup",
          this.onRenderSelectionPopup
        );
        Zotero.Reader.unregisterEventListener(
          "renderToolbar",
          this.onRenderToolbar
        );
      } catch {
        // Ignore if already unregistered
      }

      if (this.notifierID !== null) {
        try {
          Zotero.Notifier.unregisterObserver(this.notifierID);
        } catch {
          // Ignore
        }
        this.notifierID = null;
      }

      for (const ctrl of Array.from(this.controllers.values())) {
        ctrl.destroy();
      }
      this.controllers.clear();
    }
  }

  root.ZHGBridgeClass = HoverGlossBridge;
})(this);
