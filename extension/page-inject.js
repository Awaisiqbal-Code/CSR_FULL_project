/* WCE voice-audio compatibility patch for current WhatsApp Web.
   It intercepts lov-wa-audio-request before the legacy webpack Msg-store handler,
   resolves the message from IndexedDB model-storage/message, and decrypts audio
   using the message mediaKey when a direct media URL is available. */
(function () {
  const REQUEST = "lov-wa-audio-request";
  const RESPONSE = "lov-wa-audio-response";
  function post(reqId, data, error) {
    const msg = {
      source: RESPONSE,
      reqId
    };
    if (error) {
      msg.error = String(error && error.message || error);
    } else {
      msg.data = data;
    }
    window.postMessage(msg, "*");
  }
  function openDb(name) {
    return new Promise((resolve, reject) => {
      const r = indexedDB.open(name);
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error || new Error("Failed to open " + name));
    });
  }
  function reqP(r) {
    return new Promise((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  }
  function idText(v) {
    if (v == null) {
      return "";
    }
    if (typeof v === "string" || typeof v === "number") {
      return String(v);
    }
    if (typeof v === "object") {
      if (v._serialized) {
        return String(v._serialized);
      }
      if (v.id != null && typeof v.id !== "object") {
        return String(v.id);
      }
      try {
        return String(v);
      } catch (_) {
        return "";
      }
    }
    return "";
  }
  function recordHasId(obj, wanted, depth = 0, seen = new Set()) {
    if (obj == null || depth > 4) {
      return false;
    }
    if (typeof obj === "string" || typeof obj === "number") {
      return String(obj) === wanted;
    }
    if (typeof obj !== "object" || seen.has(obj)) {
      return false;
    }
    seen.add(obj);
    const priority = ["id", "msgId", "messageId", "stanzaId", "key", "wid"];
    for (const k of priority) {
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        const t = idText(obj[k]);
        if (t === wanted || t.endsWith("_" + wanted) || t.includes(wanted)) {
          return true;
        }
      }
    }
    for (const k of Object.keys(obj)) {
      if (recordHasId(obj[k], wanted, depth + 1, seen)) {
        return true;
      }
    }
    return false;
  }
  async function findMessage(id) {
    const db = await openDb("model-storage");
    try {
      if (!db.objectStoreNames.contains("message")) {
        throw new Error("model-storage/message store not found");
      }
      const tx = db.transaction("message", "readonly");
      const store = tx.objectStore("message");
      const guesses = [id, "true_" + id, "false_" + id];
      for (const key of guesses) {
        try {
          const v = await reqP(store.get(key));
          if (v && recordHasId(v, id)) {
            return v;
          }
        } catch (_) {}
      }
      return await new Promise((resolve, reject) => {
        let scanned = 0;
        const r = store.openCursor();
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const c = r.result;
          if (!c || scanned++ > 50000) {
            return resolve(null);
          }
          try {
            if (recordHasId(c.value, id)) {
              return resolve(c.value);
            }
          } catch (_) {}
          c.continue();
        };
      });
    } finally {
      db.close();
    }
  }
  function walk(obj, cb, depth = 0, seen = new Set()) {
    if (obj == null || depth > 5 || seen.has(obj)) {
      return;
    }
    if (typeof obj === "object") {
      seen.add(obj);
    }
    cb(obj);
    if (typeof obj !== "object") {
      return;
    }
    for (const k of Object.keys(obj)) {
      try {
        walk(obj[k], cb, depth + 1, seen);
      } catch (_) {}
    }
  }
  function firstDataUrl(rec) {
    let out = "";
    walk(rec, v => {
      if (!out && typeof v === "string" && /^data:audio\//i.test(v)) {
        out = v;
      }
    });
    return out;
  }
  function pick(rec, names) {
    let found;
    const wanted = new Set(names.map(x => x.toLowerCase()));
    (function scan(o, depth = 0, seen = new Set()) {
      if (found !== undefined || !o || typeof o !== "object" || depth > 5 || seen.has(o)) {
        return;
      }
      seen.add(o);
      for (const k of Object.keys(o)) {
        if (wanted.has(k.toLowerCase()) && o[k] != null && o[k] !== "") {
          found = o[k];
          return;
        }
      }
      for (const k of Object.keys(o)) {
        scan(o[k], depth + 1, seen);
      }
    })(rec);
    return found;
  }
  function b64ToBytes(s) {
    s = String(s || "").replace(/^data:[^,]+,/, "").replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) {
      s += "=";
    }
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      u[i] = bin.charCodeAt(i);
    }
    return u;
  }
  async function blobToDataUrl(blob) {
    return await new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.onerror = () => reject(fr.error || new Error("FileReader failed"));
      fr.readAsDataURL(blob);
    });
  }
  async function decryptWhatsAppAudio(encBuf, mediaKey, mime) {
    const keyBytes = mediaKey instanceof Uint8Array ? mediaKey : b64ToBytes(mediaKey);
    if (keyBytes.byteLength < 32) {
      throw new Error("Invalid mediaKey");
    }
    const baseKey = await crypto.subtle.importKey("raw", keyBytes.slice(0, 32), "HKDF", false, ["deriveBits"]);
    const info = new TextEncoder().encode("WhatsApp Audio Keys");
    const bits = await crypto.subtle.deriveBits({
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info
    }, baseKey, 896);
    const expanded = new Uint8Array(bits);
    const iv = expanded.slice(0, 16);
    const cipherKey = expanded.slice(16, 48);
    const all = new Uint8Array(encBuf);
    if (all.length <= 10) {
      throw new Error("Encrypted media is too small");
    }
    const ciphertext = all.slice(0, all.length - 10);
    const aesKey = await crypto.subtle.importKey("raw", cipherKey, {
      name: "AES-CBC"
    }, false, ["decrypt"]);
    const plain = await crypto.subtle.decrypt({
      name: "AES-CBC",
      iv
    }, aesKey, ciphertext);
    return new Blob([plain], {
      type: mime || "audio/ogg"
    });
  }
  function mediaUrlsFromRecord(rec) {
    const urls = [];
    const seen = new Set();
    function add(value) {
      if (typeof value !== "string" || !value) {
        return;
      }
      let url = value.trim();
      if (!url) {
        return;
      }

      // Some current WhatsApp records keep only a directPath.
      if (url.startsWith("/")) {
        url = "https://mmg.whatsapp.net" + url;
      }
      if (!/^https?:\/\//i.test(url)) {
        return;
      }
      if (seen.has(url)) {
        return;
      }
      seen.add(url);
      urls.push(url);
    }

    // Prefer current fields first; deprecatedMms3Url is intentionally last
    // because it is often present but expired and returns HTTP 404.
    for (const name of ["mediaUrl", "mmsUrl", "url", "directPath", "deprecatedMms3Url"]) {
      add(pick(rec, [name]));
    }

    // Fallback: collect any additional media/CDN URLs stored deeper in the
    // same message record without changing the rest of the audio pipeline.
    walk(rec, value => {
      if (typeof value === "string" && (/^https?:\/\//i.test(value) || value.startsWith("/"))) {
        add(value);
      }
    });
    return urls;
  }

  // v4.5: A voice the user has opened in the active WhatsApp chat may
  // already have a real browser audio source, even when the IndexedDB media
  // record has expired CDN links. Use it only if it belongs to the EXACT
  // WhatsApp message ID; never scrape some other chat's player.
  async function loadedAudioForMessage(id) {
    const messageId = String(id || "");
    if (!messageId || messageId.length > 200) {
      return null;
    }
    const nodes = document.querySelectorAll("[data-id], [data-testid^=\"conv-msg-\"]");
    // Avoid a long synchronous scan in a large conversation.
    for (let i = nodes.length - 1, visited = 0; i >= 0 && visited < 2000; i--, visited++) {
      const node = nodes[i];
      const candidate = node.getAttribute("data-id") || String(node.getAttribute("data-testid") || "").replace(/^conv-msg-/, "");
      if (candidate !== messageId) {
        continue;
      }
      const player = node.querySelector("audio[src], audio source[src]") || node.closest(".message-in,.message-out")?.querySelector("audio[src], audio source[src]");
      const src = player?.src || player?.getAttribute("src") || "";
      if (!/^(blob:|data:audio\/)/i.test(src)) {
        continue;
      }
      try {
        const response = await fetch(src);
        if (!response.ok) {
          continue;
        }
        const audio = await response.blob();
        if (audio.size < 32 || audio.size > 4194304) {
          continue;
        }
        return await blobToDataUrl(audio);
      } catch (_) {/* unavailable blob in another browser context */}
    }
    return null;
  }
  async function resolveAudio(id) {
    const loaded = await loadedAudioForMessage(id);
    if (loaded) {
      return loaded;
    }
    const rec = await findMessage(id);
    if (!rec) {
      throw new Error("IndexedDB message not found for " + id);
    }
    const embedded = firstDataUrl(rec);
    if (embedded) {
      return embedded;
    }
    const mediaKey = pick(rec, ["mediaKey", "media_key"]);
    const urls = mediaUrlsFromRecord(rec);
    const mime = String(pick(rec, ["mimetype", "mimeType", "mime"]) || "audio/ogg");
    if (!mediaKey) {
      throw new Error("Message found, but mediaKey is missing");
    }
    if (!urls.length) {
      throw new Error("Message found, but direct media URL is missing");
    }
    let lastError = null;
    for (const url of urls) {
      try {
        const resp = await fetch(url, {
          credentials: "omit"
        });
        if (!resp.ok) {
          lastError = new Error("Media fetch failed: HTTP " + resp.status);
          continue;
        }
        const enc = await resp.arrayBuffer();
        const blob = await decryptWhatsAppAudio(enc, mediaKey, mime);
        return await blobToDataUrl(blob);
      } catch (err) {
        lastError = err;
      }
    }
    throw lastError || new Error("Media fetch failed for all available URLs");
  }
  window.addEventListener("message", function wceAudioCompat(ev) {
    if (ev.source !== window || !ev.data || ev.data.source !== REQUEST) {
      return;
    }

    // A fallback event is intentionally allowed to reach the extension's
    // original live WhatsApp resolver below. Do not intercept it again.
    if (ev.data.__wceLegacyFallback) {
      return;
    }
    ev.stopImmediatePropagation();
    const reqId = ev.data.reqId;
    const id = ev.data.id;
    resolveAudio(id).then(data => {
      post(reqId, data, null);
    }).catch(err => {
      console.warn("WCE AUDIO COMPAT FALLBACK:", err);

      // IndexedDB can contain expired CDN URLs (HTTP 404). In that case,
      // hand the same request to the original page-inject resolver, which
      // works from WhatsApp's live in-memory message model and can request
      // fresh media. No other extension function is changed.
      const fallback = Object.assign({}, ev.data, {
        __wceLegacyFallback: true
      });
      window.dispatchEvent(new MessageEvent("message", {
        data: fallback,
        source: window
      }));
    });
  });
})();
(function () {
  var val = null;
  function findWebpackChunkKey() {
    return Object.keys(window).find(function (arg) {
      return arg.indexOf("webpackChunk") === 0;
    });
  }
  function getWebpackModules() {
    if (val) {
      return val;
    }
    var result2 = findWebpackChunkKey();
    if (!result2) {
      return null;
    }
    var val2 = window[result2];
    if (!val2 || !val2.push) {
      return null;
    }
    var val3 = null;
    var val4 = "lov_probe_" + Math.random().toString(36).slice(2);
    try {
      val2.push([[val4], {}, function (arg) {
        var obj2 = {
          req: arg,
          m: arg.m || {}
        };
        val3 = obj2;
      }]);
    } catch (e2) {
      return null;
    }
    if (val3) {
      val = val3;
    }
    return val3;
  }
  function findChatCollection() {
    var result2 = getWebpackModules();
    if (!result2) {
      return null;
    }
    var req = result2.req;
    var result3 = Object.keys(result2.m);
    for (var i2 = 0; i2 < result3.length; i2++) {
      try {
        var result4 = req(result3[i2]);
        if (!result4) {
          continue;
        }
        var list = [result4.Chat, result4.default && result4.default.Chat, result4.ChatCollection, result4.default];
        for (var i3 = 0; i3 < list.length; i3++) {
          var val2 = list[i3];
          if (val2 && typeof val2.getModelsArray === "function") {
            try {
              var result5 = val2.getModelsArray();
              if (result5 && result5.length >= 0) {
                return val2;
              }
            } catch (e2) {}
          }
        }
      } catch (e2) {}
    }
    return null;
  }
  function isGroupId(arg) {
    if (!arg) {
      return false;
    }
    var result2 = String(arg);
    return result2.indexOf("@g.us") !== -1 || result2.indexOf("@broadcast") !== -1 || result2.indexOf("-") !== -1 && result2.indexOf("@") === -1;
  }
  function normalizeSpaces(arg) {
    return String(arg || "").replace(/\s+/g, " ").trim();
  }
  function listChatsFromStore() {
    try {
      var result2 = findChatCollection();
      if (!result2) {
        return null;
      }
      var result3 = result2.getModelsArray();
      var list = [];
      for (var i2 = 0; i2 < result3.length; i2++) {
        var val2 = result3[i2];
        var val3 = val2.id && (val2.id._serialized || val2.id.toString && val2.id.toString()) || "";
        var val4 = !!val2.isGroup || isGroupId(val3);
        var val5 = val2.name || val2.formattedTitle || val2.contact && (val2.contact.name || val2.contact.pushname) || "";
        list.push({
          id: String(val3 || ""),
          name: normalizeSpaces(val5),
          isGroup: val4,
          src: "store"
        });
      }
      return list;
    } catch (e2) {
      return null;
    }
  }
  function openIndexedDb(arg) {
    return new Promise(function (arg2) {
      try {
        var result2 = indexedDB.open(arg);
        result2.onsuccess = function () {
          arg2(result2.result);
        };
        result2.onerror = function () {
          arg2(null);
        };
        result2.onblocked = function () {
          arg2(null);
        };
      } catch (e2) {
        arg2(null);
      }
    });
  }
  function getAllRecords(arg, arg2) {
    return new Promise(function (arg3) {
      try {
        if (!arg.objectStoreNames.contains(arg2)) {
          return arg3(null);
        }
        var result2 = arg.transaction(arg2, "readonly");
        var result3 = result2.objectStore(arg2);
        var result4 = result3.getAll();
        result4.onsuccess = function () {
          arg3(result4.result || []);
        };
        result4.onerror = function () {
          arg3(null);
        };
      } catch (e2) {
        arg3(null);
      }
    });
  }
  async function listChatsFromIdb() {
    try {
      var list = [];
      if (indexedDB.databases) {
        try {
          list = (await indexedDB.databases()) || [];
        } catch (e2) {
          list = [];
        }
      }
      var set = new Set(list.map(function (arg) {
        return arg && arg.name;
      }).filter(Boolean));
      ["model-storage", "wawc", "wawc_db"].forEach(function (arg) {
        set.add(arg);
      });
      var list2 = [];
      for (var val2 of set) {
        var val3 = await openIndexedDb(val2);
        if (!val3) {
          continue;
        }
        var list3 = Array.from(val3.objectStoreNames || []);
        var result2 = list3.find(function (arg) {
          return /^chat$/i.test(arg) || /chat/i.test(arg) && !/message|msg|media|reaction/i.test(arg);
        });
        if (!result2) {
          try {
            val3.close();
          } catch (e2) {}
          continue;
        }
        var val4 = await getAllRecords(val3, result2);
        try {
          val3.close();
        } catch (e2) {}
        if (!val4 || !val4.length) {
          continue;
        }
        for (var i2 = 0; i2 < val4.length; i2++) {
          var val5 = val4[i2];
          if (!val5) {
            continue;
          }
          var val6 = val5.id || val5.jid || val5.key && (val5.key.id || val5.key) || "";
          if (typeof val6 === "object" && val6) {
            val6 = val6._serialized || val6.id || String(val6);
          }
          val6 = String(val6 || "");
          if (!val6 || val6.indexOf("@status") !== -1) {
            continue;
          }
          var val7 = !!val5.isGroup || isGroupId(val6);
          var val2 = val5.name || val5.formattedTitle || val5.subject || val5.notifyName || "";
          list2.push({
            id: val6,
            name: normalizeSpaces(val2),
            isGroup: val7,
            src: "idb:" + val2
          });
        }
        if (list2.length) {
          return list2;
        }
      }
      if (list2.length) {
        return list2;
      } else {
        return null;
      }
    } catch (e2) {
      return null;
    }
  }
  var n2 = 0;
  async function publishChatList(arg) {
    var result2 = Date.now();
    if (!arg && result2 - n2 < 1500) {
      return;
    }
    n2 = result2;
    var result3 = listChatsFromStore();
    var val2 = await listChatsFromIdb();
    var map = new Map();
    function mergeChat(arg2) {
      if (!arg2) {
        return;
      }
      var val5 = arg2.id ? "id:" + arg2.id : "";
      var val6 = arg2.name ? "nm:" + arg2.name.toLowerCase() : "";
      var val7 = val5 && map.get(val5) || val6 && map.get(val6);
      if (val7) {
        val7.isGroup = val7.isGroup || arg2.isGroup;
        if (!val7.id && arg2.id) {
          val7.id = arg2.id;
        }
        if (!val7.name && arg2.name) {
          val7.name = arg2.name;
        }
      } else {
        var obj3 = {
          id: arg2.id || "",
          name: arg2.name || "",
          isGroup: !!arg2.isGroup
        };
        var val8 = obj3;
        if (val5) {
          map.set(val5, val8);
        }
        if (val6) {
          map.set(val6, val8);
        }
      }
    }
    (result3 || []).forEach(mergeChat);
    (val2 || []).forEach(mergeChat);
    var set = new Set();
    var list = [];
    for (var val3 of map.values()) {
      var val4 = (val3.id || "") + "|" + (val3.name || "").toLowerCase();
      if (set.has(val4)) {
        continue;
      }
      set.add(val4);
      list.push(val3);
    }
    if (!list.length) {
      return;
    }
    var obj2 = {
      source: "lov-wa-store",
      chats: list,
      hasStore: !!result3,
      hasIdb: !!val2,
      ts: result2
    };
    window.postMessage(obj2, "*");
  }
  var n3 = 0;
  var result = setInterval(function () {
    n3++;
    publishChatList(true);
    if (n3 > 120) {
      clearInterval(result);
      setInterval(function () {
        publishChatList(false);
      }, 5000);
    }
  }, 750);
  window.addEventListener("message", function (arg) {
    if (arg.source === window && arg.data && arg.data.source === "lov-wa-store-request") {
      publishChatList(true);
    }
  });
  function findMsgCollection() {
    var result2 = getWebpackModules();
    if (!result2) {
      return null;
    }
    var req = result2.req;
    var result3 = Object.keys(result2.m);
    for (var i2 = 0; i2 < result3.length; i2++) {
      try {
        var result4 = req(result3[i2]);
        if (!result4) {
          continue;
        }
        var list = [result4.MsgCollection, result4.Msg, result4.default && result4.default.Msg, result4.default];
        for (var i3 = 0; i3 < list.length; i3++) {
          var val2 = list[i3];
          if (val2 && typeof val2.get === "function" && (typeof val2.getModelsArray === "function" || val2.models)) {
            return val2;
          }
        }
      } catch (e2) {}
    }
    return null;
  }
  function blobToDataUrl(arg) {
    return new Promise(function (arg2, arg3) {
      var filereader = new FileReader();
      filereader.onload = function () {
        arg2(String(filereader.result));
      };
      filereader.onerror = function () {
        arg3(filereader.error || new Error("read failed"));
      };
      filereader.readAsDataURL(arg);
    });
  }
  async function downloadMessageMedia(arg) {
    var result2 = findMsgCollection();
    if (!result2) {
      throw new Error("Msg collection not found");
    }
    var val2 = null;
    try {
      val2 = result2.get(arg);
    } catch (e2) {}
    if (!val2) {
      var str = String(arg).replace(/^true_/, "false_");
      try {
        val2 = result2.get(str);
      } catch (e2) {}
    }
    if (!val2) {
      throw new Error("Msg not cached: " + arg);
    }
    if (typeof val2.downloadMedia === "function") {
      var val3 = await val2.downloadMedia();
      if (val3 && val3.size) {
        return await blobToDataUrl(val3);
      }
    }
    if (val2.mediaData) {
      if (typeof val2.mediaData.mediaBlob === "function") {
        var val4 = await val2.mediaData.mediaBlob();
        if (val4 && val4.size) {
          return await blobToDataUrl(val4);
        }
      }
      if (val2.mediaData.mediaBlob && val2.mediaData.mediaBlob.forceToBlob) {
        var val5 = await val2.mediaData.mediaBlob.forceToBlob();
        if (val5 && val5.size) {
          return await blobToDataUrl(val5);
        }
      }
    }
    if (window.WPP && window.WPP.chat && typeof window.WPP.chat.downloadMedia === "function") {
      var val6 = await window.WPP.chat.downloadMedia(arg);
      if (val6 && val6.size) {
        return await blobToDataUrl(val6);
      }
    }
    throw new Error("No download method available");
  }
  window.addEventListener("message", function (arg) {
    if (arg.source !== window || !arg.data || arg.data.source !== "lov-wa-audio-request") {
      return;
    }
    var reqId2 = arg.data.reqId;
    var id2 = arg.data.id;
    downloadMessageMedia(id2).then(function (arg2) {
      var obj2 = {
        source: "lov-wa-audio-response",
        reqId: reqId2,
        data: arg2
      };
      window.postMessage(obj2, "*");
    }).catch(function (arg2) {
      window.postMessage({
        source: "lov-wa-audio-response",
        reqId: reqId2,
        error: String(arg2 && arg2.message || arg2)
      }, "*");
    });
  });
  // Active chat id (JID / @lid) from the OPEN chat's React fiber — the only stable
  // identity available when WhatsApp message ids are bare hex. Lets the collector
  // keep two same-name contacts (e.g. two "Hammad"s) in separate conversations.
  function __wceActiveChatId() {
    var JID = /\b\d[\d-]*@(?:c\.us|g\.us|lid)\b/;
    var main = document.querySelector("#main");
    if (!main) return null;
    var fk = Object.keys(main).find(function (k) {
      return k.indexOf("__reactFiber$") === 0;
    });
    var root = fk ? main[fk] : null;
    if (!root) return null;
    var seen = new Set(),
      stack = [root],
      n = 0;
    while (stack.length && n++ < 8000) {
      var f = stack.pop();
      if (!f || seen.has(f)) continue;
      seen.add(f);
      var p = f.memoizedProps;
      if (p && typeof p === "object") {
        for (var key in p) {
          try {
            var v = p[key];
            if (v && typeof v === "object") {
              var s = v._serialized || v.id && v.id._serialized || v.wid && v.wid._serialized;
              if (typeof s === "string" && JID.test(s)) return s;
            }
          } catch (e) {}
        }
      }
      if (f.child) stack.push(f.child);
      if (f.sibling) stack.push(f.sibling);
    }
    return null;
  }
  window.addEventListener("message", function (ev) {
    if (ev.source !== window || !ev.data || ev.data.source !== "lov-wa-active-chat-request") return;
    var jid = null;
    try {
      jid = __wceActiveChatId();
    } catch (e) {}
    window.postMessage({
      source: "lov-wa-active-chat-response",
      reqId: ev.data.reqId,
      jid: jid
    }, "*");
  });
})();