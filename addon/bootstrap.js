/* global Services, Zotero */
/* eslint-disable no-unused-vars */

const PLUGIN_ID = "hover-gloss@anze-xie.github.io";

let hoverGlossScope = null;
let hoverGlossBridge = null;

function install() {
  // Nothing required at install time
}

function uninstall() {
  // Keep user's saved gloss data file intact in Zotero DataDirectory on reinstall/upgrade
}

async function readCssText(rootURI) {
  const url = rootURI + "chrome/content/styles.css";
  try {
    if (typeof Zotero?.File?.getContentsFromURL === "function") {
      return await Zotero.File.getContentsFromURL(url);
    }
  } catch (err) {
    Zotero.debug("[HoverGloss] getContentsFromURL fallback: " + err);
  }
  const win = Zotero?.getMainWindow?.();
  if (win && typeof win.fetch === "function") {
    const resp = await win.fetch(url);
    return await resp.text();
  }
  return "";
}

async function startup({ id, rootURI }) {
  const pluginId = id || PLUGIN_ID;
  hoverGlossScope = {};

  Services.scriptloader.loadSubScript(
    rootURI + "chrome/content/matcher.js",
    hoverGlossScope
  );
  Services.scriptloader.loadSubScript(
    rootURI + "chrome/content/storage.js",
    hoverGlossScope
  );
  Services.scriptloader.loadSubScript(
    rootURI + "chrome/content/readerBridge.js",
    hoverGlossScope
  );

  const cssText = await readCssText(rootURI);
  const matcher = hoverGlossScope.ZHGMatcher;
  const storage = new hoverGlossScope.ZHGStorageClass(matcher);

  hoverGlossBridge = new hoverGlossScope.ZHGBridgeClass(
    pluginId,
    matcher,
    storage,
    cssText
  );
  await hoverGlossBridge.init();
}

function shutdown() {
  if (hoverGlossBridge) {
    hoverGlossBridge.destroy();
    hoverGlossBridge = null;
  }
  hoverGlossScope = null;
}
