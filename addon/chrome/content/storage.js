/* global IOUtils, PathUtils, Zotero, globalThis */
(function (root) {
  "use strict";

  const LEGACY_DATA_FILENAME = "hover-gloss-data.json";
  const PER_PAPER_DIRNAME = "hover-gloss";
  const NOTE_TITLE_PREFIX = "Hover Gloss 气泡词表";
  const PREF_SHOW_UNDERLINES = "extensions.hover-gloss.showUnderlines";
  const PREF_INCLUDE_ANNOTATIONS =
    "extensions.hover-gloss.includeAnnotationComments";

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function decodeHtmlText(fragment) {
    return String(fragment || "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]*>/g, "")
      .replace(/&nbsp;/gi, " ")
      .replace(/&quot;/gi, '"')
      .replace(/&#39;|&apos;/gi, "'")
      .replace(/&lt;/gi, "<")
      .replace(/&gt;/gi, ">")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .trim();
  }

  function isHoverGlossNoteHtml(html, attachmentKey) {
    if (typeof html !== "string" || !html) return false;
    const hasMarker =
      html.includes('data-hover-gloss="1"') ||
      /<h[1-6][^>]*>\s*Hover Gloss 气泡词表/i.test(html);
    if (!hasMarker) return false;
    if (!attachmentKey) return true;
    const match = html.match(/data-zhg-attachment="([^"]+)"/i);
    // Match if the note belongs to this attachment OR has no attachment tag (e.g. edited in Note Editor)
    return !match || match[1] === attachmentKey;
  }

  /**
   * Serializes one paper's saved hover-gloss terms into a clean, readable Zotero Child Note HTML table.
   * Displayed right underneath the paper item in Zotero's library tree and synced automatically by Zotero.
   */
  function serializeGlossNoteHtml(termsMap, attachmentKey) {
    const entries = Object.entries(termsMap || {})
      .filter(([, rec]) => rec && rec.term && rec.translation)
      .sort(([, a], [, b]) => (b.updatedAt || 0) - (a.updatedAt || 0));

    const rowsHtml = entries
      .map(([key, rec]) => {
        const ts = Number(rec.updatedAt) || Date.now();
        return `      <tr data-zhg-key="${escapeHtml(key)}" data-zhg-ts="${ts}"><td>${escapeHtml(rec.term)}</td><td>${escapeHtml(rec.translation)}</td></tr>`;
      })
      .join("\n");

    const attAttr = attachmentKey
      ? ` data-zhg-attachment="${escapeHtml(attachmentKey)}"`
      : "";

    return (
      `<div data-schema-version="9" data-hover-gloss="1"${attAttr}>\n` +
      `  <h2>${NOTE_TITLE_PREFIX}</h2>\n` +
      `  <table>\n` +
      `    <thead>\n` +
      `      <tr><th>英文词条</th><th>中文释义</th></tr>\n` +
      `    </thead>\n` +
      `    <tbody>\n` +
      `${rowsHtml}\n` +
      `    </tbody>\n` +
      `  </table>\n` +
      `</div>`
    );
  }

  /**
   * Parses a Hover Gloss Zotero Child Note HTML table back into a terms map.
   * Resilient to Zotero ProseMirror editor edits (does not depend on data-* attributes surviving).
   */
  function parseGlossNoteHtml(html, matcher) {
    const terms = {};
    if (typeof html !== "string" || !html) return terms;

    const cleanTranslation = (raw) =>
      matcher && typeof matcher.cleanTranslationText === "function"
        ? matcher.cleanTranslationText(raw)
        : String(raw || "").trim();
    const normalizeTerm = (raw) =>
      matcher && typeof matcher.normalizeTermText === "function"
        ? matcher.normalizeTermText(raw)
        : String(raw || "").trim();
    const normalizeKey = (raw) =>
      matcher && typeof matcher.normalizeTermKey === "function"
        ? matcher.normalizeTermKey(raw)
        : normalizeTerm(raw).toLowerCase();

    const rowRegex = /<tr([^>]*)>([\s\S]*?)<\/tr>/gi;
    let rowMatch;
    while ((rowMatch = rowRegex.exec(html)) !== null) {
      const attrs = rowMatch[1] || "";
      const inner = rowMatch[2] || "";
      // Skip header rows
      if (/<th[\s>]/i.test(inner) && !/<td[\s>]/i.test(inner)) continue;

      const cells = [];
      const tdRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
      let tdMatch;
      while ((tdMatch = tdRegex.exec(inner)) !== null) {
        cells.push(decodeHtmlText(tdMatch[1]));
      }
      if (cells.length < 2) continue;

      const term = normalizeTerm(cells[0]);
      const translation = cleanTranslation(cells[1]);
      const key = normalizeKey(term);
      if (!key || !term || !translation) continue;

      const tsMatch = attrs.match(/data-zhg-ts="(\d+)"/i);
      const updatedAt = tsMatch ? Number(tsMatch[1]) : Date.now();
      terms[key] = { term, translation, updatedAt };
    }

    return terms;
  }

  class HoverGlossStorage {
    constructor(matcher) {
      this.matcher = matcher;
      this.settings = {
        showUnderlines: true,
        includeAnnotationComments: true,
      };
      this.settingsLoaded = false;
      this.paperCache = new Map(); // paperKey -> { terms: { [key]: { term, translation, updatedAt } }, noteID: number|null, loaded: boolean }
      this.legacyData = null;
      this.legacyLoaded = false;
      this.migratedLegacyKeys = new Set();
      this.savingNoteIDs = new Set();
      this.writeChain = Promise.resolve();
    }

    getLegacyFilePath() {
      const dir = Zotero?.DataDirectory?.dir;
      if (!dir || typeof PathUtils === "undefined") return null;
      return PathUtils.join(dir, LEGACY_DATA_FILENAME);
    }

    getPerPaperFilePath(paperKey) {
      const dir = Zotero?.DataDirectory?.dir;
      if (!dir || !paperKey || typeof PathUtils === "undefined") return null;
      const safeKey = String(paperKey).replace(/[^A-Za-z0-9_-]/g, "_");
      return PathUtils.join(dir, PER_PAPER_DIRNAME, `${safeKey}.json`);
    }

    loadSettingsSync() {
      if (this.settingsLoaded) return this.settings;
      try {
        if (typeof Zotero !== "undefined" && Zotero?.Prefs?.get) {
          const u = Zotero.Prefs.get(PREF_SHOW_UNDERLINES, true);
          const a = Zotero.Prefs.get(PREF_INCLUDE_ANNOTATIONS, true);
          if (typeof u === "boolean") this.settings.showUnderlines = u;
          if (typeof a === "boolean") this.settings.includeAnnotationComments = a;
        }
      } catch {
        // Use defaults
      }
      this.settingsLoaded = true;
      return this.settings;
    }

    async loadLegacyIfPresent() {
      if (this.legacyLoaded) return this.legacyData;
      this.legacyLoaded = true;
      const filePath = this.getLegacyFilePath();
      if (!filePath || typeof IOUtils === "undefined") return null;
      try {
        const exists = await IOUtils.exists(filePath);
        if (exists) {
          const raw = await IOUtils.readUTF8(filePath);
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") {
            this.legacyData = parsed;
            if (parsed.settings && typeof parsed.settings === "object") {
              // Seed preferences from legacy settings if prefs not explicitly set yet
              if (
                typeof Zotero?.Prefs?.get === "function" &&
                Zotero.Prefs.get(PREF_SHOW_UNDERLINES, true) === undefined &&
                typeof parsed.settings.showUnderlines === "boolean"
              ) {
                this.settings.showUnderlines = parsed.settings.showUnderlines;
              }
              if (
                typeof Zotero?.Prefs?.get === "function" &&
                Zotero.Prefs.get(PREF_INCLUDE_ANNOTATIONS, true) === undefined &&
                typeof parsed.settings.includeAnnotationComments === "boolean"
              ) {
                this.settings.includeAnnotationComments =
                  parsed.settings.includeAnnotationComments;
              }
            }
          }
        }
      } catch (err) {
        Zotero?.debug?.("[HoverGloss] Legacy load skipped: " + err);
      }
      return this.legacyData;
    }

    async load() {
      this.loadSettingsSync();
      await this.loadLegacyIfPresent();
      return this.settings;
    }

    getSettings() {
      return this.loadSettingsSync();
    }

    async updateSettings(patch) {
      this.loadSettingsSync();
      Object.assign(this.settings, patch);
      try {
        if (typeof Zotero !== "undefined" && Zotero?.Prefs?.set) {
          if (typeof this.settings.showUnderlines === "boolean") {
            Zotero.Prefs.set(
              PREF_SHOW_UNDERLINES,
              this.settings.showUnderlines,
              true
            );
          }
          if (typeof this.settings.includeAnnotationComments === "boolean") {
            Zotero.Prefs.set(
              PREF_INCLUDE_ANNOTATIONS,
              this.settings.includeAnnotationComments,
              true
            );
          }
        }
      } catch (err) {
        Zotero?.debug?.("[HoverGloss] Failed to save prefs: " + err);
      }
      return this.settings;
    }

    /**
     * Resolves the parent bibliographic Zotero Item for a PDF attachment itemID (if attached).
     */
    resolveParentItem(attachmentItemID) {
      if (!attachmentItemID || typeof Zotero === "undefined") return null;
      try {
        const attachment = Zotero.Items.get(attachmentItemID);
        if (!attachment) return null;
        if (attachment.parentItemID) {
          const parent = Zotero.Items.get(attachment.parentItemID);
          if (parent && !parent.deleted) return parent;
        }
      } catch {
        // Ignore lookup error
      }
      return null;
    }

    /**
     * Finds the existing Hover Gloss child note attached to a parent item (if any).
     */
    findChildNote(parentItem, paperKey) {
      if (!parentItem || typeof parentItem.getNotes !== "function") return null;
      try {
        const noteIDs = parentItem.getNotes() || [];
        let fallbackNote = null;
        for (const nid of noteIDs) {
          const note = Zotero.Items.get(nid);
          if (!note || note.deleted) continue;
          const html = note.getNote() || "";
          if (isHoverGlossNoteHtml(html, paperKey)) {
            return note;
          }
          if (!fallbackNote && isHoverGlossNoteHtml(html, null)) {
            fallbackNote = note;
          }
        }
        return fallbackNote;
      } catch {
        return null;
      }
    }

    isManagedNote(itemID) {
      if (!itemID) return false;
      for (const entry of this.paperCache.values()) {
        if (entry.noteID === itemID) return true;
      }
      try {
        const item = Zotero?.Items?.get?.(itemID);
        if (item && item.isNote?.() && !item.deleted) {
          return isHoverGlossNoteHtml(item.getNote() || "", null);
        }
      } catch {
        // Ignore
      }
      return false;
    }

    isSelfSavingNote(itemID) {
      return this.savingNoteIDs.has(itemID);
    }

    /**
     * Loads a single paper's hover-gloss terms:
     *   1. From the paper's own Zotero Child Note (displayed directly under the paper item)
     *   2. For standalone PDFs without a parent item: from <ZoteroDataDir>/hover-gloss/<paperKey>.json
     *   3. One-time automatic migration from legacy hover-gloss-data.json if present
     */
    async loadPaper(paperKey, attachmentItemID, forceReload = false) {
      if (!paperKey) return {};
      const existing = this.paperCache.get(paperKey);
      if (existing && existing.loaded && !forceReload) {
        return existing.terms;
      }

      await this.load();

      const parentItem = this.resolveParentItem(attachmentItemID);
      if (parentItem) {
        const note = this.findChildNote(parentItem, paperKey);
        if (note) {
          const terms = parseGlossNoteHtml(note.getNote() || "", this.matcher);
          this.paperCache.set(paperKey, {
            terms,
            noteID: note.id,
            loaded: true,
          });
          return terms;
        }
      }

      // Standalone PDF or no child note yet: check per-paper JSON file
      let loadedTerms = null;
      const perPaperPath = this.getPerPaperFilePath(paperKey);
      if (perPaperPath && typeof IOUtils !== "undefined") {
        try {
          if (await IOUtils.exists(perPaperPath)) {
            const raw = await IOUtils.readUTF8(perPaperPath);
            const parsed = JSON.parse(raw);
            if (parsed && parsed.terms && typeof parsed.terms === "object") {
              loadedTerms = parsed.terms;
            }
          }
        } catch (err) {
          Zotero?.debug?.("[HoverGloss] Per-paper JSON read failed: " + err);
        }
      }

      // One-time migration from legacy hover-gloss-data.json for this paper
      let migratedFromLegacy = false;
      if (
        !forceReload &&
        !loadedTerms &&
        !this.migratedLegacyKeys.has(paperKey) &&
        this.legacyData?.papers?.[paperKey]?.terms &&
        Object.keys(this.legacyData.papers[paperKey].terms).length > 0
      ) {
        this.migratedLegacyKeys.add(paperKey);
        loadedTerms = {};
        for (const [k, rec] of Object.entries(
          this.legacyData.papers[paperKey].terms
        )) {
          if (!rec || !rec.term || !rec.translation) continue;
          const cleanZh =
            typeof this.matcher.cleanTranslationText === "function"
              ? this.matcher.cleanTranslationText(rec.translation)
              : String(rec.translation).trim();
          if (!cleanZh) continue;
          loadedTerms[k] = {
            term: this.matcher.normalizeTermText(rec.term),
            translation: cleanZh,
            updatedAt: Number(rec.updatedAt) || Date.now(),
          };
        }
        migratedFromLegacy = Object.keys(loadedTerms).length > 0;
      }

      const terms = loadedTerms || {};
      this.paperCache.set(paperKey, {
        terms,
        noteID: null,
        loaded: true,
      });

      // Automatically persist migrated terms into this paper's own Zotero Child Note
      if (migratedFromLegacy && parentItem) {
        await this.persistPaper(paperKey, attachmentItemID);
      }

      return terms;
    }

    getPaperTerms(paperKey) {
      if (!paperKey) return {};
      const entry = this.paperCache.get(paperKey);
      return entry && entry.terms ? entry.terms : {};
    }

    getTerm(paperKey, rawTerm) {
      const key = this.matcher.normalizeTermKey(rawTerm);
      if (!key) return null;
      const terms = this.getPaperTerms(paperKey);
      return terms[key] || null;
    }

    persistPaper(paperKey, attachmentItemID) {
      this.writeChain = this.writeChain
        .then(async () => {
          const entry = this.paperCache.get(paperKey);
          const terms = entry ? entry.terms : {};
          const termCount = Object.keys(terms).length;
          const parentItem = this.resolveParentItem(attachmentItemID);

          if (parentItem) {
            let note = null;
            if (entry?.noteID) {
              try {
                const candidate = Zotero.Items.get(entry.noteID);
                if (candidate && !candidate.deleted) {
                  note = candidate;
                }
              } catch {
                note = null;
              }
            }
            if (!note) {
              note = this.findChildNote(parentItem, paperKey);
            }

            if (termCount === 0) {
              // Remove empty Hover Gloss child note so papers with 0 bubbles stay tidy
              if (note) {
                const nid = note.id;
                this.savingNoteIDs.add(nid);
                try {
                  if (typeof Zotero.Items.erase === "function") {
                    await Zotero.Items.erase(nid);
                  } else {
                    note.deleted = true;
                    await note.saveTx();
                  }
                } catch (err) {
                  Zotero?.debug?.(
                    "[HoverGloss] Erase empty note fallback: " + err
                  );
                  try {
                    note.deleted = true;
                    await note.saveTx();
                  } catch {
                    // Ignore
                  }
                } finally {
                  this.scheduleClearSavingFlag(nid);
                }
              }
              if (entry) entry.noteID = null;
              return;
            }

            const html = serializeGlossNoteHtml(terms, paperKey);
            if (!note) {
              note = new Zotero.Item("note");
              note.libraryID = parentItem.libraryID;
              note.parentID = parentItem.id;
              note.setNote(html);
              const savedID = await note.saveTx();
              const finalID = note.id || savedID || null;
              if (finalID) {
                this.savingNoteIDs.add(finalID);
                this.scheduleClearSavingFlag(finalID);
              }
              if (entry) entry.noteID = finalID;
            } else {
              const nid = note.id;
              this.savingNoteIDs.add(nid);
              try {
                note.setNote(html);
                await note.saveTx();
              } finally {
                this.scheduleClearSavingFlag(nid);
              }
              if (entry) entry.noteID = nid;
            }
            return;
          }

          // Fallback for standalone PDFs without a parent bibliographic item:
          // store one dedicated JSON file per PDF under <ZoteroDataDir>/hover-gloss/<paperKey>.json
          const perPaperPath = this.getPerPaperFilePath(paperKey);
          if (!perPaperPath || typeof IOUtils === "undefined") return;
          if (termCount === 0) {
            try {
              if (await IOUtils.exists(perPaperPath)) {
                await IOUtils.remove(perPaperPath);
              }
            } catch {
              // Ignore
            }
            return;
          }
          const dir = PathUtils.parent(perPaperPath);
          if (dir) {
            await IOUtils.makeDirectory(dir, { ignoreExisting: true });
          }
          await IOUtils.writeUTF8(
            perPaperPath,
            JSON.stringify({ version: 2, paperKey, terms }, null, 2)
          );
        })
        .catch((err) => {
          Zotero?.debug?.("[HoverGloss] Failed to persist paper terms: " + err);
        });
      return this.writeChain;
    }

    scheduleClearSavingFlag(noteID) {
      const clear = () => this.savingNoteIDs.delete(noteID);
      try {
        const win =
          typeof Zotero?.getMainWindow === "function"
            ? Zotero.getMainWindow()
            : null;
        if (win && typeof win.setTimeout === "function") {
          win.setTimeout(clear, 400);
          return;
        }
      } catch {
        // Ignore
      }
      clear();
    }

    async saveTerm(paperKey, rawTerm, rawTranslation, attachmentItemID) {
      if (!paperKey) return null;
      await this.loadPaper(paperKey, attachmentItemID);

      const term = this.matcher.normalizeTermText(rawTerm);
      const key = this.matcher.normalizeTermKey(term);
      const translation =
        typeof this.matcher.cleanTranslationText === "function"
          ? this.matcher.cleanTranslationText(rawTranslation)
          : String(rawTranslation || "").trim();
      if (!key || !translation) return null;

      let entry = this.paperCache.get(paperKey);
      if (!entry) {
        entry = { terms: {}, noteID: null, loaded: true };
        this.paperCache.set(paperKey, entry);
      }

      const record = {
        term,
        translation,
        updatedAt: Date.now(),
      };
      entry.terms[key] = record;
      await this.persistPaper(paperKey, attachmentItemID);
      return { key, ...record };
    }

    async deleteTerm(paperKey, keyOrTerm, attachmentItemID) {
      if (!paperKey) return false;
      await this.loadPaper(paperKey, attachmentItemID);

      const key = this.matcher.normalizeTermKey(keyOrTerm);
      const entry = this.paperCache.get(paperKey);
      if (!key || !entry || !entry.terms || !entry.terms[key]) return false;

      delete entry.terms[key];
      await this.persistPaper(paperKey, attachmentItemID);
      return true;
    }

    async clearPaper(paperKey, attachmentItemID) {
      if (!paperKey) return false;
      await this.loadPaper(paperKey, attachmentItemID);

      const entry = this.paperCache.get(paperKey);
      if (!entry) return false;
      entry.terms = {};
      await this.persistPaper(paperKey, attachmentItemID);
      return true;
    }

    exportPaperAsMarkdown(paperKey) {
      const terms = this.getPaperTerms(paperKey);
      const keys = Object.keys(terms).sort();
      const lines = [
        "| English Term | Translation |",
        "| :--- | :--- |",
      ];
      for (const k of keys) {
        const rec = terms[k];
        const safeEn = String(rec.term).replace(/\|/g, "\\|");
        const safeZh = String(rec.translation).replace(/\|/g, "\\|");
        lines.push(`| ${safeEn} | ${safeZh} |`);
      }
      return lines.join("\n");
    }
  }

  const exported = {
    HoverGlossStorage,
    serializeGlossNoteHtml,
    parseGlossNoteHtml,
    isHoverGlossNoteHtml,
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = exported;
  } else {
    root.ZHGStorageClass = HoverGlossStorage;
    root.ZHGStorageHelpers = exported;
  }
})(this);
