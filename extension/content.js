(function () {
  var obj2 = {};
  var n2 = 0;
  window.__lovDlAudio__ = function (arg) {
    return new Promise(function (arg2, arg3) {
      if (!arg) {
        return arg3(new Error("no id"));
      }
      var val = ++n2 + "_" + Date.now();
      var result2 = setTimeout(function () {
        delete obj2[val];
        arg3(new Error("audio dl timeout"));
      }, 20000);
      obj2[val] = {
        resolve: function (arg4) {
          clearTimeout(result2);
          delete obj2[val];
          arg2(arg4);
        },
        reject: function (arg4) {
          clearTimeout(result2);
          delete obj2[val];
          console.error("WCE AUDIO ERROR:", arg4);
          arg3(arg4);
        }
      };
      const obj3 = {
        source: "lov-wa-audio-request",
        reqId: val,
        id: arg
      };
      window.postMessage(obj3, "*");
    });
  };
  window.addEventListener("message", function (arg) {
    if (arg.source !== window || !arg.data || arg.data.source !== "lov-wa-audio-response") {
      return;
    }
    var val = obj2[arg.data.reqId];
    if (!val) {
      return;
    }
    if (arg.data.error) {
      val.reject(new Error(arg.data.error));
    } else {
      val.resolve(arg.data.data);
    }
  });
})();
(function () {
  // Bridge to page-inject (MAIN world): the OPEN chat's stable WhatsApp id
  // (JID / @lid), read from WhatsApp's React internals. This is the only stable
  // identity when message ids are bare hex, so it lets the collector keep two
  // same-name contacts (e.g. two "Hammad"s) in separate conversations.
  var __aidReqs = {},
    __aidSeq = 0;
  window.addEventListener("message", function (ev) {
    if (ev.source !== window || !ev.data || ev.data.source !== "lov-wa-active-chat-response") return;
    var h = __aidReqs[ev.data.reqId];
    if (!h) return;
    delete __aidReqs[ev.data.reqId];
    clearTimeout(h.t);
    h.resolve(ev.data.jid || null);
  });
  window.__wceRequestActiveChatId = function () {
    return new Promise(function (resolve) {
      var id = "aid_" + ++__aidSeq + "_" + Date.now();
      var t = setTimeout(function () {
        delete __aidReqs[id];
        resolve(null);
      }, 1000);
      __aidReqs[id] = {
        resolve: resolve,
        t: t
      };
      window.postMessage({
        source: "lov-wa-active-chat-request",
        reqId: id
      }, "*");
    });
  };
})();
(function () {
  var map2 = new Map();
  var map3 = new Map();
  try {
    window.addEventListener("message", function (arg) {
      if (arg.source !== window || !arg.data || arg.data.source !== "lov-wa-store" || !Array.isArray(arg.data.chats)) {
        return;
      }
      var map6 = new Map();
      var map7 = new Map();
      for (var i2 = 0; i2 < arg.data.chats.length; i2++) {
        var val = arg.data.chats[i2];
        if (val.name) {
          map6.set(String(val.name).replace(/\s+/g, " ").trim().toLowerCase(), !!val.isGroup);
        }
        if (val.id) {
          map7.set(String(val.id), !!val.isGroup);
        }
      }
      map2 = map6;
      map3 = map7;
    });
    window.postMessage({
      source: "lov-wa-store-request"
    }, "*");
  } catch (e3) {}
  var obj2 = {
    image: "<image omitted>",
    video: "<video omitted>",
    audio: "<audio omitted>",
    voice: "<voice message omitted>",
    document: "<document omitted>",
    sticker: "<sticker omitted>",
    gif: "<gif omitted>",
    location: "<location omitted>",
    contact: "<contact omitted>",
    poll: "<poll omitted>",
    deleted: "<message deleted>",
    unknown: "<attachment omitted>"
  };
  function detectDateOrder(arg) {
    // WCE-PATCH (A3): decide once per chat and cache. The original recomputed
    // from whatever subset it was handed, so different calls could disagree
    // about the same chat.
    if (__wceFmt) {
      return __wceFmt;
    }
    __wceFmt = __wceDetectFmt(arg || []);
    return __wceFmt;
  }
  function tallyDateOrder(arg) {
    var n5 = 0;
    var n6 = 0;
    for (var i2 = 0; i2 < arg.length; i2++) {
      var val = arg[i2] && arg[i2].timestamp;
      if (!val) {
        continue;
      }
      var m2 = val.match(/(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
      if (!m2) {
        continue;
      }
      var val2 = +m2[1];
      var val3 = +m2[2];
      if (val2 > 12 && val3 <= 12) {
        n5++;
      } else if (val3 > 12 && val2 <= 12) {
        n6++;
      }
    }
    if (n5 > n6) {
      return "DMY";
    }
    if (n6 > n5) {
      return "MDY";
    }
    try {
      var result3 = (navigator.language || "").toLowerCase();
      if (result3.indexOf("en-us") === 0 || result3.indexOf("en-ca") === 0) {
        return "MDY";
      }
    } catch (e3) {}
    return "DMY";
  }
  function parseDateString(arg, arg2) {
    if (!arg) {
      return null;
    }
    var m2 = arg.match(/(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
    if (!m2) {
      return null;
    }
    var val = +m2[1];
    var val2 = +m2[2];
    var val3 = +m2[3];
    if (val3 < 100) {
      val3 += 2000;
    }
    var val4;
    var val5;
    if (val > 12 && val2 <= 12) {
      val4 = val;
      val5 = val2;
    } else if (val2 > 12 && val <= 12) {
      val5 = val;
      val4 = val2;
    } else {
      var val6 = arg2 || "DMY";
      if (val6 === "MDY") {
        val5 = val;
        val4 = val2;
      } else {
        val4 = val;
        val5 = val2;
      }
    }
    var date = new Date(val3, val5 - 1, val4);
    if (isNaN(date.getTime())) {
      return null;
    } else {
      return date;
    }
  }
  function parseClockMinutes(arg) {
    let m2 = arg.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);
    if (!m2) {
      return null;
    }
    let result3 = Number(m2[1]);
    let result4 = Number(m2[2]);
    let val = m2[3]?.toLowerCase();
    if (val === "pm" && result3 < 12) {
      result3 += 12;
    }
    if (val === "am" && result3 === 12) {
      result3 = 0;
    }
    if (result3 > 23 || result4 > 59) {
      return null;
    } else {
      return result3 * 60 + result4;
    }
  }
  // CSR: Voice/audio/call bubbles have no data-pre-plain-text and put the
  // playback DURATION (e.g. 0:01) in their innerText. parseClockMinutes would read that
  // MM:SS as the send-time clock. Prefer a real wall-clock time, which always
  // carries AM/PM; the duration never does. Returns minutes-of-day or null.
  function __csrClockMins(text) {
    try {
      var re = /(\d{1,2}):(\d{2})\s*([ap])\.?\s?m\.?/gi;
      var m;
      while ((m = re.exec(String(text || ""))) !== null) {
        var h = Number(m[1]);
        var mi = Number(m[2]);
        var mer = m[3].toLowerCase();
        if (mer === "p" && h < 12) {
          h += 12;
        }
        if (mer === "a" && h === 12) {
          h = 0;
        }
        if (h <= 23 && mi <= 59) {
          return h * 60 + mi;
        }
      }
    } catch (e) {}
    return null;
  }
  // CSR: Remove the known media DURATION token as a WHOLE token only, so a 2:30
  // duration can never corrupt a 12:30 clock substring. Lets a 24h-locale voice
  // (no AM/PM) still resolve its real clock once the duration is gone.
  function __csrStripDuration(text, dur) {
    try {
      if (!dur) {
        return text;
      }
      var safe = String(dur).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      return String(text || "").replace(new RegExp("(^|\\s)" + safe + "(?=\\s|$)", "g"), " ");
    } catch (e) {
      return text;
    }
  }
  // CSR: Single source of truth for the minutes-of-day fallback. For non-media
  // this is exactly the previous parseClockMinutes(stamp || innerText) behavior; only
  // voice/audio/call gain the duration-safe clock preference.
  function __csrMsgMins(media, stamp, row, mediaDuration) {
    var src = stamp || row && row.innerText || "";
    if (media === "voice" || media === "audio" || media === "call") {
      var clock = __csrClockMins(src);
      if (clock != null) {
        return clock;
      }
      if (!stamp && mediaDuration) {
        src = __csrStripDuration(src, mediaDuration);
      }
    }
    return parseClockMinutes(src);
  }
  // CSR: Voices carry no data-pre-plain-text timestamp and no text, so the
  // synthetic de-dup key (timestamp|sender|dir|message|voice|) is identical for
  // two same-direction voices and the second is dropped as a false duplicate.
  // Append the bubble's own clock-minute + duration -- both stable per-voice
  // across scan passes and independent of scroll position -- so distinct voices
  // stay distinct while the SAME voice keeps one key. A key that is a real
  // WhatsApp message id (contains no "|") is returned unchanged.
  function __csrVoiceDedupKey(baseKey, media, minutes, mediaDuration, durationSeconds) {
    if (media !== "voice" && media !== "audio") {
      return baseKey;
    }
    if (typeof baseKey !== "string" || baseKey.indexOf("|") === -1) {
      return baseKey;
    }
    return baseKey + "|" + (minutes != null ? minutes : "") + "|" + (mediaDuration || "") + "|" + (durationSeconds != null ? durationSeconds : "");
  }
  function parseMmSsToMinutes(arg) {
    let m2 = arg.match(/^(\d{1,2}):(\d{2})$/);
    if (m2) {
      return Number(m2[1]) * 60 + Number(m2[2]);
    } else {
      return null;
    }
  }
  function filterMessagesByKeyword(arg, opts2) {
    let val = opts2.keyword?.trim().toLowerCase() ?? "";
    if (!val) {
      return arg;
    }
    return arg.filter(function (msg2) {
      return (msg2.text ?? "").toLowerCase().includes(val);
    });
  }
  function renderMessageBody(msg2, arg) {
    let list2 = [];
    if (msg2.media === "voice") {
      let str = "[Voice message";
      if (msg2.mediaDuration) {
        str += " Â· " + msg2.mediaDuration;
      }
      str += "]";
      list2.push(str);
    } else if (msg2.media) {
      list2.push(obj2[msg2.media]);
    }
    if (msg2.text) {
      list2.push(msg2.text);
    }
    return list2.join(" ").trim();
  }
  function formatTextLine(msg2, opts2) {
    if (msg2.system && !opts2.includeSystemMessages) {
      return "";
    }
    let result3 = renderMessageBody(msg2, opts2);
    if (!result3 && !msg2.system) {
      return "";
    }
    let list2 = [];
    if (opts2.includeTimestamps && msg2.timestamp) {
      list2.push("[" + msg2.timestamp + "]");
    }
    if (msg2.system) {
      list2.push(result3 || "");
      return list2.join(" ").trim();
    }
    let val = msg2.fromMe ? "You" : msg2.sender;
    if (opts2.includeSenderNames && val) {
      list2.push(val + ":");
    }
    list2.push(result3);
    return list2.join(" ").trim();
  }
  function orderedMessages(chat2, arg) {
    let result3 = filterMessagesByKeyword(chat2.messages, arg);
    if (arg.preserveOrder) {
      return result3;
    } else {
      return [...result3].reverse();
    }
  }
  function renderChatText(chat2, arg) {
    let filtered2 = orderedMessages(chat2, arg).map(arg2 => formatTextLine(arg2, arg)).filter(arg2 => arg2.length > 0);
    return chat2.title + "\n" + "-".repeat(chat2.title.length) + "\n" + filtered2.join("\n") + "\n";
  }
  var result2 = "=".repeat(48);
  function renderChatsText(arg, arg2) {
    return arg.map(chat2 => {
      let filtered2 = orderedMessages(chat2, arg2).map(arg3 => formatTextLine(arg3, arg2)).filter(arg3 => arg3.length > 0);
      return result2 + "\nCHAT: " + chat2.title + "\n" + result2 + "\n\n" + filtered2.join("\n");
    }).join("\n\n\n") + "\n\n" + result2 + "\nEND OF EXPORT\n" + result2 + "\n";
  }
  function escapeHtml(arg) {
    return arg.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function renderMessageHtml(msg2, opts2) {
    if (msg2.system && !opts2.includeSystemMessages) {
      return "";
    }
    let result3 = renderMessageBody(msg2, opts2);
    if (!result3 && !msg2.system) {
      return "";
    }
    if (msg2.system) {
      return "<div class=\"sys\">" + escapeHtml(result3) + "</div>";
    }
    let val = msg2.fromMe ? "out" : "in";
    let val2 = msg2.fromMe ? "You" : msg2.sender;
    let list2 = [];
    if (opts2.includeSenderNames && val2) {
      list2.push("<span class=\"who\">" + escapeHtml(val2) + "</span>");
    }
    if (opts2.includeTimestamps && msg2.timestamp) {
      list2.push("<span class=\"ts\">" + escapeHtml(msg2.timestamp) + "</span>");
    }
    return "<div class=\"row " + val + "\"><div class=\"bubble\">" + (list2.length ? "<div class=\"meta\">" + list2.join(" ") + "</div>" : "") + "<div class=\"text\">" + escapeHtml(result3).replace(/\n/g, "<br>") + "</div></div></div>";
  }
  function wrapHtmlDocument(arg, arg2) {
    return "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<title>" + escapeHtml(arg) + "</title>\n<style>\n  :root { color-scheme: light dark; }\n  body { margin: 0; font-family: -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif; background: #e5ddd5; color: #111; }\n  header { position: sticky; top: 0; background: #075e54; color: #fff; padding: 14px 18px; font-weight: 700; }\n  main { max-width: 780px; margin: 0 auto; padding: 16px; }\n  h2 { font-size: 15px; margin: 24px 0 8px; color: #075e54; }\n  .row { display: flex; margin: 4px 0; }\n  .row.out { justify-content: flex-end; }\n  .bubble { max-width: 78%; padding: 6px 9px; border-radius: 8px; background: #fff; box-shadow: 0 1px 0.5px rgba(0,0,0,.13); }\n  .row.out .bubble { background: #dcf8c6; }\n  .meta { font-size: 11px; color: #667781; margin-bottom: 2px; display: flex; gap: 8px; }\n  .who { font-weight: 700; color: #075e54; }\n  .text { font-size: 14px; white-space: pre-wrap; word-wrap: break-word; }\n  .sys { text-align: center; margin: 10px 0; }\n  .sys::before { content: \"\"; }\n  .sys { font-size: 12px; color: #54656f; background: #fdf4c8; display: inline-block; padding: 4px 10px; border-radius: 6px; }\n  .sys-wrap { text-align: center; }\n</style>\n</head>\n<body>\n<header>WhatsApp Chat Export</header>\n<main>\n" + arg2 + "\n</main>\n</body>\n</html>";
  }
  function renderChatHtml(chat2, arg, arg2) {
    let str = orderedMessages(chat2, arg).map(arg3 => renderMessageHtml(arg3, arg)).filter(arg3 => arg3.length > 0).join("\n");
    return "" + (arg2 ? "<h2>" + escapeHtml(chat2.title) + "</h2>\n" : "") + str;
  }
  function exportChatHtml(chat2, arg) {
    {
      return wrapHtmlDocument(chat2.title, renderChatHtml(chat2, arg, false));
    }
  }
  function exportChatsHtml(arg, arg2) {
    return wrapHtmlDocument("Combined export", arg.map(arg3 => renderChatHtml(arg3, arg2, true)).join("\n"));
  }
  var sleep = arg => new Promise(arg2 => setTimeout(arg2, arg));
  var n2 = 1200;
  var n3 = 2500;
  async function waitForUi(arg, {
    timeout: arg2 = 15000,
    interval: arg3 = 25
  } = {}) {
    let result3 = Date.now();
    while (true) {
      let result4 = arg();
      if (result4) {
        return result4;
      }
      if (Date.now() - result3 > arg2) {
        throw Error("Timed out waiting for WhatsApp UI");
      }
      await sleep(arg3);
    }
  }
  function getChatListPane() {
    return document.querySelector("#pane-side") ?? document.querySelector("[aria-label=\"Chat list\"]") ?? document.querySelector("div[role=\"grid\"]") ?? document.querySelector("[role=\"listitem\"]")?.parentElement ?? null;
  }
  function getChatListRows() {
    let val = getChatListPane() ?? document;
    let list2 = Array.from(val.querySelectorAll("[role=\"listitem\"]"));
    if (list2.length === 0) {
      list2 = Array.from(val.querySelectorAll("div[role=\"row\"], [role=\"gridcell\"]"));
    }
    if (list2.length === 0) {
      let set = new Set();
      list2 = Array.from(val.querySelectorAll("span[title]")).map(el2 => el2.closest("[role=\"listitem\"], div[role=\"row\"], li")).filter(arg => !arg || set.has(arg) ? false : (set.add(arg), true));
    }
    return list2;
  }
  function getChatTitleFromRow(el2) {
    let el3 = el2.querySelector("span[title]");
    if (el3?.getAttribute("title")) {
      return el3.getAttribute("title").trim();
    } else {
      return (el2.querySelector("span[dir=\"auto\"]")?.textContent ?? "").trim();
    }
  }
  function getChatPreview(nodes2) {
    let nodes3 = nodes2.querySelectorAll("span[dir=\"auto\"]");
    return (nodes3.length > 1 ? nodes3[nodes3.length - 1].textContent?.trim() : "") || undefined;
  }
  // Detect whether a WhatsApp chat is currently unread.
  function __wceIsUnreadChat(row) {
    if (!row) {
      return false;
    }
    try {
      var targetName = String(getChatTitleFromRow(row) || "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
      if (!targetName) {
        return false;
      }
      var rows = Array.from(document.querySelectorAll("[role=\"listitem\"]"));
      if (!rows.length) {
        rows = Array.from(document.querySelectorAll("div[role=\"row\"]"));
      }
      if (!rows.length) {
        rows = Array.from(document.querySelectorAll("[role=\"gridcell\"]"));
      }
      var badges = document.querySelectorAll("[data-testid=\"icon-unread-count\"]");
      for (var i = 0; i < badges.length; i++) {
        var br = badges[i].getBoundingClientRect();
        var y = (br.top + br.bottom) / 2;
        var matches = rows.filter(function (candidate) {
          var r = candidate.getBoundingClientRect();
          return y >= r.top && y <= r.bottom && candidate.querySelector("span[title]");
        });
        matches.sort(function (a, b) {
          return b.getBoundingClientRect().width - a.getBoundingClientRect().width;
        });
        if (!matches.length) {
          continue;
        }
        var titleEl = matches[0].querySelector("span[title]");
        if (!titleEl) {
          continue;
        }
        var unreadName = String(titleEl.getAttribute("title") || "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
        if (unreadName === targetName) {
          return true;
        }
      }
    } catch (e) {
      console.log("[WCE] unread check error:", e);
    }
    return false;
  }
  function isGroupRow(el2) {
    try {
      let str = (el2.querySelector("span[title]")?.getAttribute("title") || "").replace(/\s+/g, " ").trim();
      if (str) {
        let result4 = map2.get(str.toLowerCase());
        if (result4 !== undefined) {
          return result4;
        }
      }
    } catch (e3) {}
    if (el2.querySelector("[data-icon=\"default-group\"], [data-icon=\"default-group-refreshed\"], [data-icon=\"group\"]")) {
      return true;
    }
    let result3 = (el2.getAttribute("aria-label") || "").toLowerCase();
    if (/\bgroup\b/.test(result3) || /\bgruppe\b/.test(result3) || /\bgrupo\b/.test(result3) || /\bgroupe\b/.test(result3)) {
      return true;
    }
    let nodes2 = el2.querySelectorAll("span[dir=\"auto\"]");
    let val = nodes2.length > 1 ? (nodes2[nodes2.length - 1].textContent || "").trim() : "";
    let m2 = val.match(/^([^:\n]{1,40}):\s+\S/);
    if (m2) {
      let str = m2[1].trim();
      let str2 = (el2.querySelector("span[title]")?.getAttribute("title") || "").trim();
      if (str && str.toLowerCase() !== "you" && str.toLowerCase() !== str2.toLowerCase()) {
        return true;
      }
    }
    return false;
  }
  function getChatLabels(nodes2) {
    let set = new Set();
    nodes2.querySelectorAll("[aria-label]").forEach(el2 => {
      {
        let val = el2.getAttribute("data-icon") ?? "";
        if (/label/i.test(val)) {
          let str = (el2.getAttribute("aria-label") || "").trim();
          if (str) {
            set.add(str);
          }
        }
      }
    });
    return Array.from(set);
  }
  function collectVisibleChats(arg) {
    for (let val of getChatListRows()) {
      let title = getChatTitleFromRow(val);
      if (!!title && !arg.has(title)) {
        arg.set(title, {
          id: title,
          title: title,
          preview: getChatPreview(val),
          isGroup: isGroupRow(val),
          labels: getChatLabels(val)
        });
      }
    }
  }
  var map4 = new Map();
  function rememberScrollPositions(scroller2) {
    try {
      var scrollTop = scroller2.scrollTop;
      for (var val of getChatListRows()) {
        var title = normalizeTitleKey(getChatTitleFromRow(val));
        if (title) {
          map4.set(title, scrollTop);
        }
      }
    } catch (e3) {}
  }
  function findScrollable(scroller2) {
    if (scroller2.scrollHeight > scroller2.clientHeight + 20) {
      return scroller2;
    } else {
      return Array.from(scroller2.querySelectorAll("div")).find(scroller3 => {
        let result3 = getComputedStyle(scroller3);
        return /(auto|scroll)/.test(result3.overflowY) && scroller3.scrollHeight > scroller3.clientHeight + 20;
      }) ?? scroller2;
    }
  }
  var __LOV_TIME_RE = /^(\d{1,2})[:.](\d{2})(?:\s*([ap])\.?\s?m?\.?)?$/i;
  var __LOV_DATE_RE = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/;
  var __lovNamesCache = null;
  var __lovNamesDay = null;
  function __lovNorm(v) {
    return String(v == null ? "" : v).toLowerCase().replace(/[\s.,\u00a0]+/g, "");
  }
  function __lovDayNames() {
    var stamp = new Date().toDateString();
    if (__lovNamesCache && __lovNamesDay === stamp) {
      return __lovNamesCache;
    }
    var map = Object.create(null);
    try {
      var lang = document.documentElement && document.documentElement.lang || navigator.language || "en";
      var longFmt = new Intl.DateTimeFormat(lang, {
        weekday: "long"
      });
      var shortFmt = new Intl.DateTimeFormat(lang, {
        weekday: "short"
      });
      var today = new Date();
      for (var i = 0; i <= 6; i++) {
        var d = new Date(today.getTime());
        d.setDate(today.getDate() - i);
        var a = __lovNorm(longFmt.format(d));
        var b = __lovNorm(shortFmt.format(d));
        if (a && map[a] === undefined) {
          map[a] = i;
        }
        if (b && map[b] === undefined) {
          map[b] = i;
        }
      }
      try {
        var rtf = new Intl.RelativeTimeFormat(lang, {
          numeric: "auto"
        });
        var t0 = __lovNorm(rtf.format(0, "day"));
        var t1 = __lovNorm(rtf.format(-1, "day"));
        if (t0) {
          map[t0] = 0;
        }
        if (t1) {
          map[t1] = 1;
        }
      } catch (e) {}
    } catch (e) {}
    map.today = 0;
    map.yesterday = 1;
    __lovNamesCache = map;
    __lovNamesDay = stamp;
    return map;
  }
  function __lovLooksLikeStamp(t) {
    if (!t) {
      return false;
    }
    if (__LOV_TIME_RE.test(t) || __LOV_DATE_RE.test(t)) {
      return true;
    }
    return __lovDayNames()[__lovNorm(t)] !== undefined;
  }
  function __lovRowLabel(nodes2) {
    try {
      var nodes = nodes2.querySelectorAll("span,div");
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.firstElementChild) {
          continue;
        }
        var t = (n.textContent || "").trim();
        if (!t || t.length > 24) {
          continue;
        }
        if (__lovLooksLikeStamp(t)) {
          return t;
        }
      }
    } catch (e) {}
    return null;
  }
  function __lovDateOrder() {
    try {
      var rows = getChatListRows();
      var samples = [];
      for (var i = 0; i < rows.length; i++) {
        var l = __lovRowLabel(rows[i]);
        if (l && __LOV_DATE_RE.test(l)) {
          samples.push({
            timestamp: l
          });
        }
      }
      return detectDateOrder(samples);
    } catch (e) {
      try {
        return detectDateOrder([]);
      } catch (e2) {
        return "DMY";
      }
    }
  }
  function __lovParseDate(s, order) {
    var limit = Date.now() + 86400000;
    var orders = [order, order === "MDY" ? "DMY" : "MDY"];
    for (var i = 0; i < orders.length; i++) {
      var d = parseDateString(s, orders[i]);
      if (!d) {
        continue;
      }
      d = new Date(d.getTime());
      d.setHours(23, 59, 59, 999);
      if (d.getTime() <= limit) {
        return d;
      }
    }
    return null;
  }
  function __lovLabelToDate(label, order) {
    var s = String(label || "").trim();
    var m;
    if (__LOV_DATE_RE.test(s)) {
      return __lovParseDate(s, order);
    }
    if (m = s.match(__LOV_TIME_RE)) {
      var h = +m[1];
      var mi = +m[2];
      if (m[3]) {
        h = h % 12;
        if (/p/i.test(m[3])) {
          h += 12;
        }
      }
      var t = new Date();
      t.setHours(h, mi, 0, 0);
      if (t.getTime() > Date.now() + 60000) {
        t.setDate(t.getDate() - 1);
      }
      return t;
    }
    var back = __lovDayNames()[__lovNorm(s)];
    if (back === undefined) {
      return null;
    }
    var w = new Date();
    w.setHours(23, 59, 59, 999);
    w.setDate(w.getDate() - back);
    return w;
  }
  function __lovIsPinned(el2) {
    try {
      return !!el2.querySelector("[data-icon=\"pinned\"],[data-icon=\"pinned2\"],[data-icon=\"pinned-refreshed\"],[data-icon=\"status-pinned\"]");
    } catch (e) {
      return false;
    }
  }
  function __lovRowState(arg, ctx) {
    var label = __lovRowLabel(arg);
    if (!label) {
      return "unknown";
    }
    var d = __lovLabelToDate(label, ctx.order);
    if (!d) {
      return "unknown";
    }
    if (d.getTime() >= ctx.cutoffTime) {
      return "fresh";
    } else {
      return "stale";
    }
  }
  async function __lovMakeCtx(__lovOpts) {
    var opts = __lovOpts;
    try {
      if (!opts || opts.dayRange == null) {
        var got = await chrome.storage.local.get("export-options");
        var saved = got && got["export-options"];
        if (saved && saved.dayRange != null) {
          opts = {
            dayRange: saved.dayRange
          };
        }
      }
    } catch (e) {}
    try {
      var cutoff = getCutoffDate(opts);
      return {
        days: getWindowDays(opts),
        cutoffTime: cutoff.getTime(),
        order: __lovDateOrder(),
        stopAfter: 8,
        minScans: 3,
        scans: 0,
        trailingStale: 0,
        kept: 0,
        skippedIds: new Set()
      };
    } catch (e) {
      return null;
    }
  }
  function __lovCollect(arg, ctx) {
    if (!ctx) {
      return collectVisibleChats(arg);
    }
    var rows = getChatListRows();
    var trailing = 0;
    ctx.scans++;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var id = getChatTitleFromRow(row);
      if (!id) {
        continue;
      }
      var state = __lovRowState(row, ctx);
      if (state === "stale") {
        if (!__lovIsPinned(row)) {
          trailing++;
        }
        if (!arg.has(id)) {
          ctx.skippedIds.add(id);
        }
        continue;
      }
      if (state === "fresh") {
        trailing = 0;
      }
      if (!arg.has(id)) {
        arg.set(id, {
          id: id,
          title: id,
          preview: getChatPreview(row),
          isGroup: isGroupRow(row),
          labels: getChatLabels(row)
        });
        ctx.kept++;
      }
    }
    ctx.trailingStale = trailing;
    return trailing;
  }
  function __lovShouldStop(ctx) {
    return !!ctx && !!(ctx.scans >= ctx.minScans) && !!(ctx.trailingStale >= ctx.stopAfter);
  }
  async function runFullExport(__lovOpts) {
    const __lovCtx = await __lovMakeCtx(__lovOpts);
    let result3 = findScrollable(await waitForUi(() => getChatListRows().length > 0 ? getChatListPane() : null, {
      timeout: 20000
    }));
    let scrollTop = result3.scrollTop;
    let map6 = new Map();
    __lovCollect(map6, __lovCtx);
    rememberScrollPositions(result3);
    result3.scrollTop = 0;
    result3.dispatchEvent(new Event("scroll", {
      bubbles: true
    }));
    await sleep(60);
    let n5 = 0;
    for (let i2 = 0; i2 < n2; i2++) {
      __lovCollect(map6, __lovCtx);
      rememberScrollPositions(result3);
      if (__lovShouldStop(__lovCtx)) {
        break;
      }
      let result4 = Math.max(0, result3.scrollHeight - result3.clientHeight);
      if (result3.scrollTop >= result4 - 4) {
        n5 += 1;
        if (n5 >= 2) {
          break;
        }
        await sleep(60);
      } else {
        n5 = 0;
        result3.scrollTop = Math.min(result4, result3.scrollTop + Math.max(200, result3.clientHeight * 0.8));
        result3.dispatchEvent(new Event("scroll", {
          bubbles: true
        }));
        await sleep(35);
      }
    }
    const obj3 = {};
    function __wceNorm(value) {
      return String(value || "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
    }
    var __wceUnreadKeys = new Set(Array.from(__lovCtx && __lovCtx.__wceUnreadIds || []).map(__wceNorm));
    var __wceFinalChats = Array.from(map6.values()).filter(function (chat) {
      return !__wceUnreadKeys.has(__wceNorm(chat && chat.id));
    });
    console.log("[WCE] FINAL FILTERED CHATS:", __wceFinalChats.map(function (c) {
      return c.id;
    }));
    obj3.bubbles = true;
    result3.scrollTop = scrollTop;
    result3.dispatchEvent(new Event("scroll", obj3));
    var __wceFinalUnreadSummary = Array.from(__lovCtx && __lovCtx.__wceUnreadSummary || []);

    // Keep the latest unread summary available to UI/export/audit code.
    window.__wceLastUnreadSummary = __wceFinalUnreadSummary;
    try {
      chrome.storage.local.set({
        "wce-unread-summary": __wceFinalUnreadSummary,
        "wce-unread-count": __wceFinalUnreadSummary.length
      });
    } catch (e) {}

    // Useful internally; GET_CHATS also returns explicit metadata below.
    __wceFinalChats.__wceUnreadSummary = __wceFinalUnreadSummary;
    return __wceFinalChats;
  }
  function normalizeTitleKey(arg) {
    return arg.replace(/\s+/g, " ").trim().toLowerCase();
  }
  function simulateClick(arg) {
    const obj3 = {
      bubbles: true,
      cancelable: true,
      view: window
    };
    let val = obj3;
    for (let val2 of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
      arg.dispatchEvent(new MouseEvent(val2, val));
    }
  }
  async function openChatByTitle(arg) {
    let title = normalizeTitleKey(arg);
    let title2 = normalizeTitleKey(getOpenChatTitle());
    for (let i2 = 0; i2 < 3; i2++) {
      let val = await findChatRowByTitle(arg);
      if (!val) {
        throw Error("Chat \"" + arg + "\" not found in list");
      }
      simulateClick(val.querySelector("span[title]") ?? val.querySelector("[role=\"button\"], [tabindex]") ?? val);
      let val2 = await waitForUi(() => {
        let title3 = normalizeTitleKey(getOpenChatTitle());
        if (title3 === title) {
          return true;
        }
        if (i2 >= 1 && title3 && title3 !== title2 && getMessageRows().length > 0) {
          return true;
        }
        return null;
      }, {
        timeout: 2500,
        interval: 20
      }).catch(() => false);
      await waitForUi(() => getMessageRows().length > 0 ? true : getMainPane(), {
        timeout: 8000
      });
      if (val2) {
        return;
      }
      title2 = normalizeTitleKey(getOpenChatTitle());
      await sleep(120);
    }
    throw Error("WhatsApp did not switch to \"" + arg + "\"");
  }
  async function findChatRowByTitle(arg) {
    let result3 = findScrollable(await waitForUi(() => getChatListPane(), {
      timeout: 20000
    }));
    let title = normalizeTitleKey(arg);
    let fn = () => getChatListRows().find(arg2 => normalizeTitleKey(getChatTitleFromRow(arg2)) === title);
    let result4 = fn();
    if (result4) {
      return result4;
    }
    if (map4.has(title)) {
      let result5 = map4.get(title);
      if (Math.abs(result5 - result3.scrollTop) > 4) {
        result3.scrollTop = result5;
        result3.dispatchEvent(new Event("scroll", {
          bubbles: true
        }));
        await sleep(40);
        let result6 = fn();
        if (result6) {
          return result6;
        }
      }
    }
    let fn2 = () => Math.max(0, result3.scrollHeight - result3.clientHeight);
    let fn3 = () => Math.max(200, result3.clientHeight * 0.8);
    let scrollTop = result3.scrollTop;
    let fn4 = async arg2 => {
      result3.scrollTop = arg2;
      result3.dispatchEvent(new Event("scroll", {
        bubbles: true
      }));
      await sleep(40);
    };
    for (let i2 = 0; i2 < n2; i2++) {
      let result5 = fn2();
      if (result3.scrollTop >= result5 - 4) {
        break;
      }
      await fn4(Math.min(result5, result3.scrollTop + fn3()));
      let result6 = fn();
      if (result6) {
        return result6;
      }
    }
    if (scrollTop > 4) {
      await fn4(0);
      let result5 = fn();
      if (result5) {
        return result5;
      }
      for (let i2 = 0; i2 < n2; i2++) {
        let result6 = fn2();
        if (result3.scrollTop >= scrollTop || result3.scrollTop >= result6 - 4) {
          break;
        }
        await fn4(Math.min(result6, result3.scrollTop + fn3()));
        let result7 = fn();
        if (result7) {
          return result7;
        }
      }
    }
    return null;
  }
  function getMainPane() {
    return document.querySelector("#main") ?? document.querySelector("div[role=\"application\"]")?.closest("div") ?? null;
  }
  function getOpenChatTitle() {
    let result3 = getMainPane();
    let val = result3?.querySelector("header span[title]") ?? result3?.querySelector("header span[dir='auto']") ?? null;
    return val?.getAttribute("title")?.trim() || val?.textContent?.trim() || "Chat";
  }
  function getMessageContainer() {
    let result3 = getMainPane();
    if (!result3) {
      return null;
    }
    let el2 = result3.querySelector("div[role=\"application\"]");
    if (el2 && el2.querySelector(".message-in, .message-out, div[data-id]")) {
      return el2;
    }
    let el3 = result3.querySelector(".copyable-area");
    if (el3 && el3.querySelector(".message-in, .message-out, div[data-id]")) {
      return el3;
    } else {
      return result3.querySelector(".message-in, .message-out, div[data-id]")?.parentElement ?? result3;
    }
  }
  function findMessageScroller() {
    let result3 = getMainPane();
    if (!result3) {
      return null;
    }
    let filtered2 = Array.from(result3.querySelectorAll("div")).filter(scroller2 => {
      {
        let result5 = getComputedStyle(scroller2);
        return /(auto|scroll)/.test(result5.overflowY) && scroller2.scrollHeight > scroller2.clientHeight + 40;
      }
    });
    let filtered3 = filtered2.filter(el2 => el2.querySelector(".message-in, .message-out, div[data-id]"));
    if (filtered3.length > 0) {
      return filtered3.sort((scroller2, scroller3) => scroller3.scrollHeight - scroller3.clientHeight - (scroller2.scrollHeight - scroller2.clientHeight))[0];
    }
    if (filtered2.length > 0) {
      return filtered2.sort((scroller2, scroller3) => scroller3.scrollHeight - scroller3.clientHeight - (scroller2.scrollHeight - scroller2.clientHeight))[0];
    }
    let result4 = getMessageContainer();
    while (result4) {
      let result5 = getComputedStyle(result4);
      if (/(auto|scroll)/.test(result5.overflowY) && result4.scrollHeight > result4.clientHeight) {
        return result4;
      }
      result4 = result4.parentElement;
    }
    return result3.querySelector(".copyable-area") ?? result3;
  }
  // WCE-PATCH (VOICE-2026): WhatsApp now keeps the message id on an
  // ancestor (data-testid="conv-msg-...") instead of the inner msg-container.
  function __wceFindDataId(el) {
    if (!el) {
      return "";
    }
    var p = el;
    for (var i = 0; i < 25 && p; i++, p = p.parentElement) {
      var id = p.getAttribute?.("data-id");
      if (id) {
        return id;
      }
      var testid = p.getAttribute?.("data-testid");
      if (testid && testid.startsWith("conv-msg-")) {
        return testid.replace("conv-msg-", "");
      }
    }
    var child = el.querySelector?.("[data-id]");
    if (child) {
      return child.getAttribute("data-id") || "";
    }
    var conv = el.querySelector?.("[data-testid^=\"conv-msg-\"]");
    if (conv) {
      return (conv.getAttribute("data-testid") || "").replace("conv-msg-", "");
    }
    return "";
  }
  function buildSyntheticKey(arg, msg2) {
    return __wceFindDataId(arg) || [msg2.timestamp, msg2.sender, msg2.fromMe ? "out" : "in", msg2.system ? "system" : "message", msg2.media ?? "", msg2.text].join("|");
  }
  function getMediaUrl(el2) {
    let val = el2.querySelector("img[src^='blob:'], img[src^='data:'], video[src^='blob:'], video[src^='data:'], audio[src^='blob:'], audio[src^='data:']")?.getAttribute("src") ?? undefined;
    if (val && (val.startsWith("blob:") || val.startsWith("data:"))) {
      return val;
    } else {
      return undefined;
    }
  }
  function scanRenderedRows() {
    let list2 = [];
    for (let val of getMessageRows()) {
      // WCE-PATCH (P1): the loading loop rescanned every rendered bubble on
      // each poll and re-ran the full parse over all of them. Results are now
      // cached against the node, so a rescan costs a WeakMap lookup.
      let __hit = __wceNodeCache.get(val);
      if (__hit !== undefined) {
        if (__hit !== null) {
          list2.push(__hit);
        }
        continue;
      }
      let result3 = isSystemRow(val);
      let result4 = val.classList.contains("message-out");
      let {
        timestamp: result5,
        sender: result6
      } = parseStampAndSender(val);
      let val2 = result3 ? undefined : detectMediaType(val);
      let result7 = extractSelectableText(val);
      if (!result7 && !val2 && !result3) {
        __wceNodeCache.set(val, null);
        continue;
      }
      let obj3 = {
        timestamp: result5,
        sender: result6 || (result4 ? "You" : ""),
        fromMe: result4,
        text: result3 ? (val.innerText ?? "").trim() : result7,
        system: result3,
        media: val2,
        mediaUrl: val2 ? getMediaUrl(val) : undefined,
        mediaDuration: val2 === "voice" ? __lovDur__(val) : undefined
      };
      let __entry = {
        key: buildSyntheticKey(val, obj3),
        message: obj3
      };
      // Only cache fully-rendered bubbles: a node still hydrating can report an
      // empty timestamp, and caching that would freeze the bad value in place.
      if (result5) {
        __wceNodeCache.set(val, __entry);
      }
      list2.push(__entry);
    }
    return list2;
  }
  async function fetchAsDataUrl(arg) {
    let val = await (await fetch(arg)).blob();
    return await new Promise((arg2, arg3) => {
      let filereader = new FileReader();
      filereader.onload = () => arg2(String(filereader.result));
      filereader.onerror = () => arg3(filereader.error ?? Error("read failed"));
      filereader.readAsDataURL(val);
    });
  }
  var map5 = new Map();
  var n4 = 7;
  /* ===================== WCE-PATCH: helpers ===================== */
  // Parsed-bubble cache, keyed on the DOM node. The loading loop rescans the
  // pane constantly; without this, every rescan re-ran the full parse (regex,
  // media probe, innerText) across every rendered bubble.
  var __wceNodeCache = new WeakMap();

  // Resolved timestamps live in a side table rather than on the message
  // objects. Those objects are structured-cloned to the panel and fed to the
  // txt/html formatters, so adding fields to them would leak internals into
  // exported output.
  var __wceTsMap = new WeakMap();
  function __wceGetTs(m) {
    var e = __wceTsMap.get(m);
    if (e) {
      return e.ts;
    } else {
      return undefined;
    }
  }

  // Per-chat date-format decision, reset when a chat is opened.
  var __wceFmt = null;
  function __wceResetFmt() {
    __wceFmt = null;
  }

  // Build a Date from (a, b, y) under an explicit ordering. Returns null if the
  // result is not a real calendar date, so 31/02 is rejected rather than
  // rolling over into March.
  function __wceMake(a, b, y, order) {
    if (y < 100) {
      y += 2000;
    }
    var day = order === "MDY" ? b : a;
    var mon = order === "MDY" ? a : b;
    if (mon < 1 || mon > 12 || day < 1 || day > 31) {
      return null;
    }
    var dt = new Date(y, mon - 1, day);
    if (isNaN(dt.getTime())) {
      return null;
    }
    if (dt.getDate() !== day || dt.getMonth() !== mon - 1) {
      return null;
    }
    return dt;
  }
  function __wceTriple(ts) {
    if (!ts) {
      return null;
    }
    var m = String(ts).match(/(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
    if (m) {
      return {
        a: +m[1],
        b: +m[2],
        y: +m[3]
      };
    } else {
      return null;
    }
  }

  // WhatsApp shows relative labels instead of a date for recent days.
  function __wceRelative(ts) {
    if (!ts) {
      return null;
    }
    var s = String(ts).toLowerCase();
    var now = new Date();
    if (/\btoday\b|\bhoy\b|\baujourd/.test(s)) {
      var d0 = new Date(now);
      d0.setHours(0, 0, 0, 0);
      return d0;
    }
    if (/\byesterday\b|\bayer\b|\bhier\b/.test(s)) {
      var d1 = new Date(now);
      d1.setHours(0, 0, 0, 0);
      d1.setDate(d1.getDate() - 1);
      return d1;
    }
    return null;
  }

  // Decide DMY vs MDY once per chat, using four signals in decreasing strength.
  //
  // The original only had signal 1, applied to whatever subset of messages
  // happened to be passed in. In a chat where every day component is <= 12 it
  // fell straight through to locale, which silently inverts dates for anyone
  // whose WhatsApp locale differs from their browser locale.
  function __wceDetectFmt(msgs) {
    var dmy = 0;
    var mdy = 0;
    var triples = [];
    for (var i = 0; i < msgs.length; i++) {
      var t = __wceTriple(msgs[i] && msgs[i].timestamp);
      if (!t) {
        continue;
      }
      triples.push(t);
      if (t.a > 12 && t.b <= 12) {
        dmy++;
      } else if (t.b > 12 && t.a <= 12) {
        mdy++;
      }
    }
    // 1. A component above 12 cannot be a month. Conclusive.
    if (dmy > mdy) {
      return "DMY";
    }
    if (mdy > dmy) {
      return "MDY";
    }

    // 2. No message can be dated in the future. If one reading puts dates past
    //    today and the other does not, the other is correct. e.g. on 25 Aug,
    //    "05/09" read as DMY is 5 Sep, which has not happened yet.
    if (triples.length > 0) {
      var horizon = Date.now() + 172800000; // +2d absorbs timezone skew
      var future = {
        DMY: 0,
        MDY: 0
      };
      ["DMY", "MDY"].forEach(function (ord) {
        for (var k = 0; k < triples.length; k++) {
          var d = __wceMake(triples[k].a, triples[k].b, triples[k].y, ord);
          if (d && d.getTime() > horizon) {
            future[ord]++;
          }
        }
      });
      if (future.DMY === 0 && future.MDY > 0) {
        return "DMY";
      }
      if (future.MDY === 0 && future.DMY > 0) {
        return "MDY";
      }
    }

    // 3. Messages arrive oldest-first, so the correct reading is the one that
    //    yields a non-decreasing sequence.
    if (triples.length > 1) {
      var score = {
        DMY: 0,
        MDY: 0
      };
      ["DMY", "MDY"].forEach(function (ord) {
        var prev = null;
        var ok = 0;
        var bad = 0;
        for (var j = 0; j < triples.length; j++) {
          var d = __wceMake(triples[j].a, triples[j].b, triples[j].y, ord);
          if (!d) {
            bad += 2;
            continue;
          }
          if (prev !== null) {
            if (d.getTime() >= prev) {
              ok++;
            } else {
              bad++;
            }
          }
          prev = d.getTime();
        }
        score[ord] = ok - bad;
      });
      if (score.DMY > score.MDY) {
        return "DMY";
      }
      if (score.MDY > score.DMY) {
        return "MDY";
      }
    }

    // 4. Locale. Only reached when both readings are genuinely consistent with
    //    the data, in which case no signal can distinguish them.
    try {
      var lang = (navigator.language || "").toLowerCase();
      if (lang.indexOf("en-us") === 0 || lang.indexOf("en-ca") === 0) {
        return "MDY";
      }
    } catch (e) {}
    return "DMY";
  }

  // Resolve every message to a concrete epoch, recorded in __wceTsMap.
  //
  // Messages whose own timestamp string is unreadable are filled in from their
  // chronological neighbours instead of being discarded. That discard is what
  // made in-range messages disappear from exports with no error.
  // OFF by default: diagnostics only. Enabled per-tab by running
  // localStorage.setItem('csr_debug','1') in the WhatsApp Web console, and turned
  // off again with localStorage.removeItem('csr_debug'). When off it does nothing
  // and never touches extraction, so normal syncs are unchanged. It exists to
  // pinpoint WHY a specific voice/message is missed (detection, de-dup, or date)
  // without loosening the live matchers blindly.
  function __csrDbg() {
    try {
      return localStorage.getItem('csr_debug') === '1';
    } catch (e) {
      return false;
    }
  }
  function __csrDbgLog(tag, obj) {
    if (!__csrDbg()) return;
    try {
      console.log('[CSR-DBG] ' + tag, JSON.stringify(obj));
    } catch (e) {}
  }
  function __wceResolve(msgs, fmt) {
    if (!msgs || !msgs.length) {
      return msgs;
    }
    fmt = fmt || __wceDetectFmt(msgs);
    var i;
    var m;
    var dt;
    var tod;
    for (i = 0; i < msgs.length; i++) {
      m = msgs[i];
      if (!m) {
        continue;
      }
      dt = __wceRelative(m.timestamp);
      if (!dt) {
        var t = __wceTriple(m.timestamp);
        dt = t ? __wceMake(t.a, t.b, t.y, fmt) : null;
        // If the chosen ordering yields an impossible date, the other ordering
        // is the only remaining reading -- take it rather than lose the message.
        if (!dt && t) {
          dt = __wceMake(t.a, t.b, t.y, fmt === "DMY" ? "MDY" : "DMY");
        }
      }
      if (dt) {
        tod = parseClockMinutes(m.timestamp || "");
        if (tod != null) {
          dt = new Date(dt.getTime());
          dt.setHours(Math.floor(tod / 60), tod % 60, 0, 0);
        }
        __wceTsMap.set(m, {
          ts: dt.getTime(),
          exact: true,
          inferred: false
        });
      } else if (m.tsMs != null) {
        // Voice/media bubbles carry no data-pre-plain-text date text, but the
        // collector already derived a day from the nearest day-divider (msg.tsMs).
        // Use it (inferred) so voice-only/media-only chats are not left date-less
        // and unsortable. The backend accepts 'inferred' timestamps.
        __wceTsMap.set(m, {
          ts: m.tsMs,
          exact: false,
          inferred: true
        });
      } else {
        __wceTsMap.set(m, {
          ts: null,
          exact: false,
          inferred: false
        });
        __csrDbgLog('undated', {
          media: m.media || 'text',
          time: m.timestamp || '',
          tsMs: m.tsMs ?? null,
          textLen: (m.text || '').length
        });
      }
    }
    // Backward fill: an undated message is no older than the next dated one.
    var next = null;
    for (i = msgs.length - 1; i >= 0; i--) {
      if (!msgs[i]) {
        continue;
      }
      var e = __wceTsMap.get(msgs[i]);
      if (e && e.ts != null) {
        next = e.ts;
      } else if (next != null) {
        __wceTsMap.set(msgs[i], {
          ts: next,
          exact: false,
          inferred: true
        });
      }
    }
    // Forward fill for any remaining leading gap.
    var prev = null;
    for (i = 0; i < msgs.length; i++) {
      if (!msgs[i]) {
        continue;
      }
      var e2 = __wceTsMap.get(msgs[i]);
      if (e2 && e2.ts != null) {
        prev = e2.ts;
      } else if (prev != null) {
        __wceTsMap.set(msgs[i], {
          ts: prev,
          exact: false,
          inferred: true
        });
      }
    }
    return msgs;
  }

  // Wait for a DOM change, a predicate, or a deadline -- whichever is first.
  // Resolves { hit, mutated }. `mutated` separates "the pane is completely
  // inert" (we are at the top of the history) from "a spinner is up and it is
  // still fetching" -- the distinction the old fixed-budget polling could not
  // make, and the reason confirming end-of-chat used to be so slow.
  // `stopOnMutation` returns at the first sign of life, so that probe is cheap.
  function __wceAwaitMutation(el, budgetMs, predicate, stopOnMutation) {
    return new Promise(function (resolve) {
      var done = false;
      var obs = null;
      var timer = null;
      var poll = null;
      var mutated = false;
      function finish(v) {
        if (done) {
          return;
        }
        done = true;
        if (obs) {
          try {
            obs.disconnect();
          } catch (e) {}
        }
        if (timer) {
          clearTimeout(timer);
        }
        if (poll) {
          clearInterval(poll);
        }
        resolve({
          hit: v,
          mutated: mutated
        });
      }
      function check() {
        try {
          if (predicate && predicate()) {
            finish(true);
          }
        } catch (e) {}
      }
      function onMut() {
        mutated = true;
        check();
        if (stopOnMutation) {
          finish(false);
        }
      }
      try {
        obs = new MutationObserver(onMut);
        obs.observe(el, {
          childList: true,
          subtree: true
        });
      } catch (e) {
        obs = null;
      }
      // Safety net: catches attribute-only reflows, and keeps things moving if
      // the observer failed to attach at all.
      poll = setInterval(check, 120);
      timer = setTimeout(function () {
        finish(false);
      }, budgetMs);
      check();
    });
  }

  /* =================== end WCE-PATCH: helpers =================== */

  function getWindowDays(opts2) {
    var val = opts2 && opts2.dayRange;
    val = Number(val);
    if (isFinite(val) && val > 0) {
      return val;
    } else {
      return n4;
    }
  }
  function describeWindow(arg) {
    var result3 = getWindowDays(arg);
    if (result3 <= 1) {
      return "last 24 hours";
    } else {
      return "last " + result3 + " days";
    }
  }
  function resolveMessageDate(msg2, arg) {
    var date = parseDateString(msg2.timestamp, arg);
    if (!date) {
      return null;
    }
    var result3 = parseClockMinutes(msg2.timestamp);
    if (result3 != null) {
      date = new Date(date.getTime());
      date.setHours(Math.floor(result3 / 60), result3 % 60, 0, 0);
    }
    return date;
  }
  function filterByCutoff(arg, arg2) {
    if (!arg2) {
      return arg;
    }
    // WCE-PATCH (A1): this read `!!ts && ts >= cutoff`, so any message whose
    // timestamp string failed to parse was dropped outright -- in-range
    // messages vanishing from the export with no error anywhere. Resolve
    // against neighbours first, then compare; anything still unresolvable is
    // kept rather than lost.
    var date = detectDateOrder(arg);
    __wceResolve(arg, date);
    var __cut = arg2.getTime();
    return arg.filter(function (arg3) {
      if (!arg3) {
        return false;
      }
      var t = __wceGetTs(arg3);
      if (t == null) {
        return true;
      }
      return t >= __cut;
    });
  }
  function filterToWindow(arg) {
    return filterByCutoff(arg, getCutoffDate());
  }
  function isBeforeCutoff(arg, arg2) {
    if (!arg2) {
      return false;
    }
    var date = resolveMessageDate(arg, "DMY");
    var date2 = resolveMessageDate(arg, "MDY");
    if (!date && !date2) {
      return null;
    }
    return (!date || date < arg2) && (!date2 || date2 < arg2);
  }
  function keepIfInWindow(arg, arg2) {
    var result3 = isBeforeCutoff(arg, arg2);
    if (result3 === null) {
      return true;
    } else {
      return !result3;
    }
  }
  function anyBeforeCutoff(arg, arg2) {
    for (let val of arg) {
      let result3 = isBeforeCutoff(val, arg2);
      if (result3 !== null) {
        return result3;
      }
    }
    return false;
  }
  // ===================== WCE-PATCH: rewritten loader =====================
  //
  // What was wrong with the original:
  //   * After each scroll it polled every 20ms for up to 650ms, and every poll
  //     rescanned and re-parsed every rendered bubble. On a long chat that is
  //     quadratic, and was the main reason exports appeared to hang. (P1/P3)
  //   * It gave up after 2 consecutive empty rounds. On a slow connection
  //     WhatsApp simply had not delivered the next page yet, so the export
  //     truncated silently -- in-range messages missing, no error. (A4)
  //   * `unshift(...batch)` re-indexed the whole array each round and passes
  //     every element as an argument, which overflows the stack outright on a
  //     large chat. (P2)
  //   * No wall-clock bound, so one pathological chat could stall a whole
  //     100-chat run indefinitely. (P4)
  //
  // How it works now:
  //   * Waiting is mutation-driven, so a round ends the moment WhatsApp
  //     renders instead of burning a fixed budget.
  //   * Waits are sized from the load latency actually observed in this chat.
  //   * A two-phase wait separates "pane is inert, we are at the top" from
  //     "pane is alive but slow", so finishing a short chat costs ~300ms
  //     instead of several seconds of escalating timeouts.
  //   * Stall recovery escalates over 5 attempts for a live-but-slow pane,
  //     which is what fixes the truncation, while an inert pane is confirmed
  //     in 2 quick rounds.
  //   * Append-then-reverse instead of unshift, and a per-chat wall clock.
  async function loadBoundedHistory(arg, arg2, arg3 = false, arg4) {
    __wceResetFmt();
    let result3 = findMessageScroller();
    if (!result3) {
      return scanRenderedRows().map(arg5 => arg5.message);
    }
    let seen = new Set(); // dedupe keys across rounds
    let olderPages = []; // pages loaded by scrolling up, newest page last
    let initial = []; // what was on screen when we started
    let mediaQueue = [];
    let startedAt = Date.now();

    // Per-chat ceiling. Hitting it ends this chat cleanly with whatever was
    // collected, rather than blocking every chat queued behind it.
    const CHAT_BUDGET_MS = 90000;
    const budgetExceeded = () => Date.now() - startedAt > CHAT_BUDGET_MS;

    // Append without spreading: `push(...arr)` passes every element as an
    // argument, which is exactly the overflow the original unshift hit.
    const appendAll = (dst, srcArr) => {
      for (let i = 0; i < srcArr.length; i++) {
        dst.push(srcArr[i]);
      }
      return dst;
    };
    const collect = prepend => {
      let fresh = [];
      for (let entry of scanRenderedRows()) {
        if (seen.has(entry.key)) {
          continue;
        }
        seen.add(entry.key);
        let msg = entry.message;
        if ((msg.media === "voice" || msg.media === "audio") && entry.key && String(entry.key).length <= 200 && !String(entry.key).includes("|")) {
          msg.sourceMessageId = String(entry.key);
        }
        if (arg3 && keepIfInWindow(msg, arg4)) {
          mediaQueue.push({
            m: msg,
            k: entry.key
          });
        }
        fresh.push(msg);
      }
      if (fresh.length > 0) {
        if (prepend) {
          olderPages.push(fresh); // reversed on the way out
        } else {
          appendAll(initial, fresh);
        }
      }
      arg(seen.size);
      return fresh.length;
    };

    // Oldest history first, then whatever was initially on screen.
    const assemble = () => {
      let out = [];
      for (let p = olderPages.length - 1; p >= 0; p--) {
        appendAll(out, olderPages[p]);
      }
      appendAll(out, initial);
      return out;
    };

    // The cutoff check only ever needs the oldest messages, which live in the
    // most recently loaded page. Rebuilding the whole array each iteration just
    // to inspect its head would put the quadratic cost straight back in.
    const oldestSlice = () => olderPages.length > 0 ? olderPages[olderPages.length - 1] : initial;
    const fireScroll = () => {
      result3.dispatchEvent(new Event("scroll", {
        bubbles: true
      }));
    };

    // Load latency observed in this chat, used to size every wait. A chat
    // delivering pages in 50ms does not need a multi-second budget to confirm
    // it has reached the top; a genuinely slow one still gets a generous one.
    let maxLoadMs = 120;
    const budget = (mult, lo, hi) => Math.max(lo, Math.min(hi, Math.round(maxLoadMs * mult)));

    // Two-phase wait.
    //   Phase A: give the pane a short window to show ANY activity. WhatsApp
    //     renders its spinner within a frame or two of a scroll that will
    //     fetch history, so silence here means we are at the top -- and we can
    //     say so in ~300ms rather than waiting out a content-sized budget.
    //     This is what makes short chats cheap.
    //   Phase B: only once the pane has stirred do we spend the larger budget
    //     waiting for messages to actually land.
    const awaitNew = async contentBudgetMs => {
      let got = collect(true);
      if (got > 0) {
        return {
          count: got,
          mutated: true
        };
      }
      let baseline = getMessageRows().length;
      let baseH = result3.scrollHeight;
      const arrived = () => getMessageRows().length !== baseline || result3.scrollHeight !== baseH;
      let t0 = Date.now();
      let a = await __wceAwaitMutation(result3, budget(2.5, 250, 1000), arrived, true);
      let count = collect(true);
      if (count > 0) {
        let took = Date.now() - t0;
        if (took > maxLoadMs) {
          maxLoadMs = Math.min(took, 5000);
        }
        return {
          count: count,
          mutated: true
        };
      }
      if (!a.mutated) {
        return {
          count: 0,
          mutated: false
        };
      } // inert -> at top

      let spent = Date.now() - t0;
      let remaining = Math.max(200, contentBudgetMs - spent);
      await __wceAwaitMutation(result3, remaining, arrived, false);
      count = collect(true);
      if (count > 0) {
        let took = Date.now() - t0;
        if (took > maxLoadMs) {
          maxLoadMs = Math.min(took, 5000);
        }
      }
      return {
        count: count,
        mutated: true
      };
    };

    // Prime: jump to the bottom and wait for the first render.
    result3.scrollTop = result3.scrollHeight;
    fireScroll();
    await __wceAwaitMutation(result3, 4000, () => getMessageRows().length > 0, false);
    collect(false);
    let reachedCutoff = !!arg4 && !!anyBeforeCutoff(oldestSlice(), arg4);
    let softStalls = 0; // pane reacted but produced nothing -> still loading
    let hardStalls = 0; // pane completely inert -> top of history

    for (let i = 0; i < n3 && !reachedCutoff && !arg2(); i++) {
      if (budgetExceeded()) {
        break;
      }
      result3.scrollTop = 0;
      fireScroll();
      let r = await awaitNew(budget(6, 300, 2500));
      if (arg4 && anyBeforeCutoff(oldestSlice(), arg4)) {
        reachedCutoff = true;
        break;
      }
      if (r.count > 0) {
        softStalls = 0;
        hardStalls = 0;
        continue;
      }

      // Nothing new. If the pane never mutated, WhatsApp did not even render a
      // spinner, so there is no more history -- confirm once and stop, rather
      // than waiting out several escalating budgets for a chat that has ended.
      if (!r.mutated) {
        hardStalls++;
        if (hardStalls >= 2) {
          break;
        }
      } else {
        // Alive but slow: keep escalating. 5 attempts, not 2 -- this is the
        // truncation fix.
        softStalls++;
        if (softStalls >= 5) {
          break;
        }
      }
      let attempt = softStalls + hardStalls;
      result3.scrollTop = 24 + attempt * 8;
      fireScroll();
      await sleep(60);
      result3.scrollTop = 0;
      fireScroll();

      // After an inert round the only question is "is it really inert?", which
      // resolves fast. Escalating budgets are for a demonstrably live pane.
      let r2 = await awaitNew(r.mutated ? budget(8 + attempt * 4, 400, 4000) : budget(3, 300, 1000));
      if (r2.count > 0) {
        softStalls = 0;
        hardStalls = 0;
        if (arg4 && anyBeforeCutoff(oldestSlice(), arg4)) {
          reachedCutoff = true;
          break;
        }
      } else if (!r2.mutated) {
        hardStalls++;
        if (hardStalls >= 2) {
          break;
        }
      }
    }

    // Final sweep: pick up anything rendered during the last wait.
    collect(true);
    if (arg3 && mediaQueue.length > 0 && !arg2()) {
      let cursor = 0;
      let worker = async () => {
        while (true) {
          let idx = cursor++;
          if (idx >= mediaQueue.length || arg2()) {
            return;
          }
          let msg = mediaQueue[idx].m;
          if (msg.mediaUrl) {
            msg.mediaData = await fetchAsDataUrl(msg.mediaUrl).catch(() => undefined);
          } else if (msg.media === "voice") {
            msg.mediaData = await (window.__lovDlAudio__ ? window.__lovDlAudio__(mediaQueue[idx].k) : Promise.resolve()).catch(() => undefined);
          }
        }
      };
      await Promise.all(Array.from({
        length: Math.min(6, mediaQueue.length)
      }, worker));
    }
    result3.scrollTop = result3.scrollHeight;
    return assemble();
  }
  // =================== end WCE-PATCH: rewritten loader ===================

  // CSR v4.8: mixed WhatsApp message DOM support. Newer voice bubbles can
  // have msg-container only, even in a chat where text bubbles still use
  // message-in/message-out. The old all-or-nothing fallback missed those voices.
  // CSR v4.9: Inspect mixed DOM message wrappers AND message-local call events.
  // In v4.5 the broad call sweep was removed to prevent group-header false
  // positives, but genuine event-only rows also disappeared. The second pass
  // now stays inside the active conversation and requires a real call event.
  function getMessageRows() {
    var root = getMessageContainer() ?? document;
    var raw = Array.from(root.querySelectorAll("div.message-in, div.message-out, div[data-id][data-testid^='conv-msg-'], div[data-testid^='conv-msg-'], [data-testid='msg-container'], [data-testid='call-event'], [data-testid='call-log-message'], [data-testid='call-message']"));
    // Do not scan the whole WhatsApp page, group header or Calls tab.
    // Include genuine call rows that lack the usual message-in/out selectors.
    var candidateRows = root.querySelectorAll("[role='row'], [data-testid*='call-event'], [data-testid*='call-log'], div[data-id]");
    for (var c = 0; c < candidateRows.length && c < 1500; c++) {
      var candidate = candidateRows[c];
      if (typeof __lovIsCallRow === "function" && __lovIsCallRow(candidate)) {
        raw.push(candidate);
      }
    }
    function canonical(node) {
      if (!node || !node.closest) {
        return node;
      }
      var bubble = node.closest(".message-in, .message-out, [data-testid^=\"conv-msg-\"]");
      if (bubble) {
        return bubble.closest(".message-in, .message-out") || bubble;
      }
      var p = node;
      for (var depth = 0; depth < 8 && p; depth++, p = p.parentElement) {
        if (p === root || p.id === "main" || p.classList?.contains("copyable-area")) {
          break;
        }
        var id = p.getAttribute?.("data-id") || String(p.getAttribute?.("data-testid") || "").replace(/^conv-msg-/, "");
        if (/^(?:true|false)_[^\s|]{6,}$/i.test(id)) {
          return p;
        }
      }
      return node;
    }
    var seenIds = new Set();
    var seenNodes = new Set();
    var result = [];
    for (var i = 0; i < raw.length; i++) {
      var node = canonical(raw[i]);
      if (!node || seenNodes.has(node)) {
        continue;
      }
      var id = __csrTrustedMessageId(node);
      if (id && seenIds.has(id)) {
        continue;
      }
      var ancestor = node.parentElement;
      var nested = false;
      for (var depth = 0; depth < 8 && ancestor; depth++, ancestor = ancestor.parentElement) {
        if (seenNodes.has(ancestor)) {
          nested = true;
          break;
        }
        if (ancestor === root) {
          break;
        }
      }
      if (!id && nested) {
        continue;
      }
      seenNodes.add(node);
      if (id) {
        seenIds.add(id);
      }
      result.push(node);
    }
    // Mixed native wrappers and event-only rows must be processed in DOM order
    // so neighboring day dividers supply the correct timestamp context.
    try {
      result.sort(function (a, b) {
        if (a === b) {
          return 0;
        }
        var rel = a.compareDocumentPosition(b);
        if (rel & 4) {
          return -1;
        }
        if (rel & 2) {
          return 1;
        }
        return 0;
      });
    } catch (_) {}
    return result;
  }
  function findStampHost(el2) {
    return el2.querySelector("[data-pre-plain-text]") ?? el2.closest("[data-pre-plain-text]") ?? null;
  }
  function parseStampAndSender(arg) {
    let val = findStampHost(arg)?.getAttribute("data-pre-plain-text") ?? "";
    let m2 = val.match(/^\[(.+?)\]\s*(.*?):\s*$/);
    if (m2) {
      return {
        timestamp: m2[1].trim(),
        sender: m2[2].trim()
      };
    }
    let m3 = val.match(/^\[(.+?)\]/);
    return {
      timestamp: m3 ? m3[1].trim() : "",
      sender: ""
    };
  }
  function detectMediaType(el2) {
    if (el2.querySelector("[data-icon=\"media-cancel\"], [aria-label*=\"This message was deleted\"]")) {
      return "deleted";
    }
    if (el2.querySelector("[data-icon=\"audio-play\"], [data-icon=\"ptt-status\"], audio, button[aria-label=\"Play voice message\"], span[aria-label=\"Voice message\"], div[aria-label=\"Voice note progress slider\"]")) {
      return "voice";
    }
    if (el2.querySelector("img[src^='blob:'], img[src^='data:'], [data-icon='media-download'] + img, [aria-label*='Photo']")) {
      return "image";
    }
    if (el2.querySelector("video, [aria-label*='Video']")) {
      return "video";
    }
    if (el2.querySelector("[data-icon=\"sticker\"], [aria-label*=\"Sticker\"]")) {
      return "sticker";
    }
    if (el2.querySelector("[data-icon=\"document\"], [data-icon=\"doc\"], [aria-label*=\"Document\"]")) {
      return "document";
    }
    if (el2.querySelector("[data-icon=\"poll\"], [aria-label*=\"Poll\"]")) {
      return "poll";
    }
    if (el2.querySelector("[data-icon=\"location\"], [aria-label*=\"Location\"]")) {
      return "location";
    }
    if (el2.querySelector("[data-icon=\"contact\"], [aria-label*=\"Contact card\"]")) {
      return "contact";
    }
  }
  function extractSelectableText(row) {
    // A reply bubble holds TWO selectable texts: the quoted preview and the actual
    // message. Verified in the live DOM, the quote always sits inside a
    // "quoted-mention" container (also matched by [data-testid*=quoted] /
    // [aria-label*=quot]), while the real message does not -- and both carry
    // data-pre-plain-text, so direction/stamp cannot tell them apart. So drop any
    // text inside a quoted container, then pick the longest of what remains. If a
    // bubble somehow has only quoted text, fall back to all of it so no message is
    // lost. Plain (non-reply) messages have no quoted text and are unchanged.
    var all = Array.from(row.querySelectorAll(".copyable-text span.selectable-text, span.selectable-text, .selectable-text.copyable-text"));
    if (all.length === 0) {
      return "";
    }
    var QUOTE_SEL = '[class*="quoted"], [data-testid*="quoted"], [aria-label*="quot" i]';
    var own = all.filter(function (n) {
      try {
        return !n.closest(QUOTE_SEL);
      } catch (e) {
        return true;
      }
    });
    var pick = own.length > 0 ? own : all;
    var texts = pick.map(n => (n.innerText ?? n.textContent ?? "").trim()).filter(t => t.length > 0);
    if (texts.length > 0) {
      return texts.sort((a, b) => b.length - a.length)[0];
    }
    return "";
  }
  function isSystemRow(el2) {
    // Current WhatsApp messages no longer always have message-in/message-out
    // or data-pre-plain-text. A conv-msg/msg-container is still a real message,
    // not a system row.
    if (el2.classList.contains("message-in") || el2.classList.contains("message-out")) {
      return false;
    }
    if (el2.matches?.("[data-testid^='conv-msg-']") || el2.querySelector?.("[data-testid='msg-container']")) {
      return false;
    }
    return !findStampHost(el2);
  }
  function dedupeScannedMessages() {
    let list2 = [];
    let set = new Set();
    for (let val of scanRenderedRows()) {
      if (!set.has(val.key)) {
        set.add(val.key);
        list2.push(val.message);
      }
    }
    return list2;
  }
  async function collectOpenChatMessages(progress, arg = false, arg2) {
    await waitForUi(() => getMessageRows().length > 0 ? true : getMainPane(), {
      timeout: 20000
    });
    let title = getOpenChatTitle();
    const obj3 = {
      phase: "loading",
      currentTitle: title,
      messagesProcessed: 0
    };
    progress.emit(obj3);
    let val = await loadBoundedHistory(arg3 => progress.emit({
      phase: "loading",
      currentTitle: title,
      messagesProcessed: arg3
    }), progress.shouldCancel, arg, arg2);
    const obj4 = {
      phase: "parsing",
      currentTitle: title
    };
    progress.emit(obj4);
    let val2 = val.length > 0 ? val : dedupeScannedMessages();
    const obj5 = {
      phase: "parsing",
      currentTitle: title,
      messagesProcessed: val2.length
    };
    progress.emit(obj5);
    return {
      title: title,
      messages: val2
    };
  }
  async function exportChatsSequentially(arg, progress, arg2 = false, arg3) {
    let list2 = [];
    let list3 = [];
    for (let i2 = 0; i2 < arg.length && !progress.shouldCancel(); i2++) {
      const obj3 = {
        phase: "scanning",
        currentIndex: i2,
        currentTitle: arg[i2],
        totalChats: arg.length
      };
      progress.emit(obj3);
      let val = null;
      let val2 = null;
      for (let i3 = 0; i3 < 2 && !progress.shouldCancel(); i3++) {
        try {
          await openChatByTitle(arg[i2]);
          val2 = await collectChatWithinWindow({
            emit: arg4 => progress.emit({
              ...arg4,
              currentIndex: i2,
              totalChats: arg.length
            }),
            shouldCancel: progress.shouldCancel
          }, arg2, arg3, arg[i2]);
          // The chat is open now, so read its stable WhatsApp id (JID/@lid) from
          // WhatsApp's internals — the identity that keeps same-name contacts apart.
          // Retry once if the open chat is still settling, so a bulk sync captures
          // the id for EVERY chat, not just the ones that happened to be ready.
          try {
            if (val2) {
              var __wid = await window.__wceRequestActiveChatId();
              if (!__wid) {
                await sleep(300);
                __wid = await window.__wceRequestActiveChatId();
              }
              val2.waId = __wid;
            }
          } catch (e) {}
          val = null;
          break;
        } catch (e3) {
          val = e3 instanceof Error ? e3.message : String(e3);
          val2 = null;
          await sleep(250);
        }
      }
      if (val2) {
        const obj4 = {
          ...val2
        };
        obj4.reqId = arg[i2];
        list2.push(obj4);
      } else {
        const obj4 = {
          id: arg[i2],
          title: arg[i2],
          error: val || "Could not read this chat"
        };
        list3.push(obj4);
        const obj5 = {
          phase: "skipped",
          currentIndex: i2,
          currentTitle: arg[i2],
          totalChats: arg.length
        };
        progress.emit(obj5);
      }
    }
    list2.skipped = list3;
    return list2;
  }
  function safeFilename(arg, arg2 = "chat") {
    return (arg.replace(/[<>:"/\\|?*\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().replace(/\.+$/, "") || arg2).slice(0, 120);
  }
  function makeUniqueNamer() {
    let map6 = new Map();
    return arg => {
      let val = map6.get(arg) ?? 0;
      map6.set(arg, val + 1);
      if (val === 0) {
        return arg;
      } else {
        return arg + " (" + val + ")";
      }
    };
  }
  function downloadTextFile(arg, arg2, arg3) {
    const obj3 = {
      type: "DOWNLOAD",
      filename: arg,
      text: arg2,
      mime: arg3
    };
    return sendDownloadRequest(obj3);
  }
  function downloadDataUrl(arg, arg2) {
    const obj3 = {
      type: "DOWNLOAD",
      filename: arg,
      dataUrl: arg2
    };
    return sendDownloadRequest(obj3);
  }
  function sendDownloadRequest(arg) {
    return new Promise((arg2, arg3) => {
      chrome.runtime.sendMessage(arg, arg4 => {
        let lastError = chrome.runtime.lastError;
        if (lastError) {
          return arg3(Error(lastError.message));
        }
        if (arg4?.ok) {
          arg2();
        } else {
          arg3(Error(arg4?.error ?? "Download failed"));
        }
      });
    });
  }
  function exportFileExtension(opts2) {
    if (opts2.format === "html") {
      return "html";
    } else {
      return "txt";
    }
  }
  function exportMimeType(opts2) {
    if (opts2.format === "html") {
      return "text/html";
    } else {
      return "text/plain";
    }
  }
  function exportSingleChat(arg, opts2) {
    if (opts2.format === "html") {
      return exportChatHtml(arg, opts2);
    } else {
      return renderChatText(arg, opts2);
    }
  }
  function __wceGetUnreadSummary() {
    if (Array.isArray(window.__wceLastUnreadSummary)) {
      return window.__wceLastUnreadSummary;
    } else {
      return [];
    }
  }
  function __wceUnreadTextBlock() {
    var list = __wceGetUnreadSummary();
    var lines = ["UNREAD CHATS SKIPPED: " + list.length];
    if (list.length) {
      lines.push("");
      for (var i = 0; i < list.length; i++) {
        lines.push(i + 1 + ". " + list[i]);
      }
    }
    lines.push("", result2, "");
    return lines.join("\n");
  }
  function __wceUnreadHtmlBlock() {
    var list = __wceGetUnreadSummary();
    var items = list.map(function (item) {
      return "<li>" + escapeHtml(String(item)) + "</li>";
    }).join("");
    return "<section style=\"margin:0 0 18px;padding:12px 14px;border-radius:8px;background:#fff3cd;color:#111;\"><strong>Unread chats skipped: " + list.length + "</strong>" + (list.length ? "<ol style=\"margin:8px 0 0 20px;padding:0;\">" + items + "</ol>" : "") + "</section>";
  }
  function exportAllChats(arg, opts2) {
    if (opts2.format === "html") {
      var html = exportChatsHtml(arg, opts2);
      return html.replace("<main>\n", "<main>\n" + __wceUnreadHtmlBlock() + "\n");
    }
    return __wceUnreadTextBlock() + renderChatsText(arg, opts2);
  }
  function mimeToExtension(arg) {
    let part = arg.slice(5, arg.indexOf(";"));
    return {
      "image/jpeg": "jpg",
      "image/jpg": "jpg",
      "image/png": "png",
      "image/webp": "webp",
      "image/gif": "gif",
      "video/mp4": "mp4",
      "video/webm": "webm",
      "audio/ogg": "ogg",
      "audio/mpeg": "mp3",
      "audio/mp4": "m4a",
      "audio/wav": "wav"
    }[part] ?? (part.split("/")[1] || "bin");
  }
  async function downloadChatMedia(chat2, arg) {
    let filtered2 = filterMessagesByKeyword(chat2.messages, arg).filter(arg2 => !!arg2.mediaData);
    if (filtered2.length === 0) {
      return 0;
    }
    let val = safeFilename(chat2.title) || "chat";
    let n5 = 0;
    for (let i2 = 0; i2 < filtered2.length; i2++) {
      let val2 = filtered2[i2];
      let result3 = mimeToExtension(val2.mediaData);
      let val3 = val + "/" + String(i2 + 1).padStart(4, "0") + "-" + (val2.media ?? "media") + "." + result3;
      try {
        await downloadDataUrl(val3, val2.mediaData);
        n5 += 1;
      } catch {}
    }
    return n5;
  }
  async function downloadChatAudioMedia(chat2, arg) {
    let filtered2 = filterMessagesByKeyword(chat2.messages, arg).filter(msg2 => !!msg2.mediaData && (msg2.media === "audio" || msg2.media === "voice"));
    if (filtered2.length === 0) {
      return 0;
    }
    let val = safeFilename(chat2.title) || "chat";
    let n5 = 0;
    for (let i2 = 0; i2 < filtered2.length; i2++) {
      let val2 = filtered2[i2];
      let result3 = mimeToExtension(val2.mediaData);
      let val3 = val + "/audio/" + String(i2 + 1).padStart(4, "0") + "-" + (val2.media ?? "audio") + "." + result3;
      try {
        await downloadDataUrl(val3, val2.mediaData);
        n5 += 1;
      } catch {}
    }
    return n5;
  }
  async function exportAndDownloadChat(arg, arg2) {
    let result3 = makeUniqueNamer();
    let result4 = exportFileExtension(arg2);
    let result5 = exportMimeType(arg2);
    let n5 = 0;
    for (let val of arg) {
      let result6 = exportSingleChat(val, arg2);
      await downloadTextFile(result3(safeFilename(val.title)) + "." + result4, result6, result5);
      if (arg2.exportMedia) {
        await downloadChatMedia(val, arg2);
      }
      if (arg2.exportAudio) {
        await downloadChatAudioMedia(val, arg2);
      }
      n5 += 1;
    }
    return n5;
  }
  async function exportAndDownloadAllChats(arg, arg2, arg3 = "whatsapp-export-combined") {
    let result3 = exportAllChats(arg, arg2);
    let result4 = exportFileExtension(arg2);
    await downloadTextFile(safeFilename(arg3) + "." + result4, result3, exportMimeType(arg2));
    if (arg2.exportMedia) {
      for (let val of arg) {
        await downloadChatMedia(val, arg2);
      }
    }
    if (arg2.exportAudio) {
      for (let val of arg) {
        await downloadChatAudioMedia(val, arg2);
      }
    }
  }
  var flag = false;
  function getCutoffDate(arg) {
    let result3 = getWindowDays(arg);
    // WCE-PATCH (A2): this used a rolling 24h window for dayRange <= 1 but a
    // midnight-aligned one for anything larger, so "last 7 days" actually
    // returned up to 8 calendar days. One rolling window for every range now,
    // matching the "last N days" wording the UI shows.
    return new Date(Date.now() - result3 * 86400000);
  }
  function sendProgress(arg) {
    const obj3 = {
      type: "PROGRESS",
      progress: arg
    };
    let val = obj3;
    chrome.runtime.sendMessage(val).catch(() => undefined);
  }
  function makeSingleChatProgress(arg) {
    return {
      emit: arg2 => sendProgress({
        totalChats: 1,
        currentIndex: 0,
        currentTitle: "",
        messagesProcessed: 0,
        ...arg,
        ...arg2
      }),
      shouldCancel: () => flag
    };
  }
  chrome.runtime.onMessage.addListener((opts2, arg, arg2) => {
    (async () => {
      try {
        switch (opts2.type) {
          case "CSR_FETCH_VOICE":
            {
              const sourceId = String(opts2.sourceMessageId || "");
              if (!sourceId || sourceId.length > 500) {
                throw new Error("Voice source ID missing");
              }
              if (typeof window.__lovDlAudio__ !== "function") {
                throw new Error("WhatsApp voice resolver unavailable");
              }
              const dataUrl = await window.__lovDlAudio__(sourceId);
              if (typeof dataUrl !== "string" || !/^data:audio\/(?:ogg|mpeg|mp3|mp4|webm|wav|x-wav)(?:;\s*codecs\s*=\s*\"?[a-z0-9._+-]+\"?)?;base64,/i.test(dataUrl)) {
                throw new Error("WhatsApp did not provide playable audio");
              }
              if (dataUrl.length > 5600000) {
                throw new Error("Voice exceeds the 4 MiB upload limit");
              }
              arg2({
                ok: true,
                dataUrl
              });
              return;
            }
          case "PING":
            arg2({
              ok: true,
              type: "PONG"
            });
            return;
          case "GET_CHATS":
            {
              const __wceDays = Number(opts2.dayRange);
              const __wceChats = await runFullExport(Number.isFinite(__wceDays) && __wceDays > 0 ? {
                dayRange: Math.min(730, Math.ceil(__wceDays))
              } : undefined);
              const __wceUnreadChats = Array.from(__wceChats && __wceChats.__wceUnreadSummary || window.__wceLastUnreadSummary || []);
              arg2({
                ok: true,
                type: "CHATS",
                chats: __wceChats,
                unreadCount: __wceUnreadChats.length,
                unreadChats: __wceUnreadChats
              });
              return;
            }
          case "SCRAPE_CURRENT":
            {
              flag = false;
              let val = await collectChatWithinWindow(makeSingleChatProgress({
                totalChats: 1
              }));
              const obj3 = {
                totalChats: 1,
                currentIndex: 0,
                currentTitle: val.title,
                messagesProcessed: val.messages.length,
                phase: "done"
              };
              sendProgress(obj3);
              arg2({
                ok: true,
                type: "SCRAPED",
                chats: [val]
              });
              return;
            }
          case "SCRAPE_CHATS":
            {
              flag = false;
              let val = await exportChatsSequentially(opts2.ids, makeSingleChatProgress({
                totalChats: opts2.ids.length
              }), false, Number.isFinite(Number(opts2.cutoffMs)) && Number(opts2.cutoffMs) > 946684800000 ? new Date(Number(opts2.cutoffMs)) : opts2.windowHours === 25 ? new Date(Date.now() - 90000000) : undefined);
              sendProgress({
                totalChats: opts2.ids.length,
                currentIndex: opts2.ids.length,
                currentTitle: "",
                messagesProcessed: val.reduce((arg3, chat2) => arg3 + chat2.messages.length, 0),
                phase: flag ? "cancelled" : "done"
              });
              arg2({
                ok: true,
                type: "SCRAPED",
                chats: val.map(function (chat) {
                  const msgs = chat.messages || [];
                  __wceResolve(msgs, __wceDetectFmt(msgs));
                  return {
                    ...chat,
                    messages: msgs.map(function (m) {
                      const entry = __wceTsMap.get(m);
                      return {
                        ...m,
                        timestampMs: entry && entry.ts != null ? entry.ts : null,
                        timestampQuality: entry ? entry.exact ? "exact" : entry.inferred ? "inferred" : "unknown" : "unknown"
                      };
                    })
                  };
                }),
                skipped: val.skipped || []
              });
              return;
            }
          case "EXPORT_CURRENT":
            {
              flag = false;
              let val = !!opts2.options.exportMedia || !!opts2.options.exportAudio;
              let result3 = map5.get(normalizeTitleKey(getOpenChatTitle()));
              let date = getCutoffDate(opts2.options);
              let val2;
              if (result3 && Date.now() - result3.cachedAt < 900000 && (result3.hasMedia || !val) && result3.cutoff != null && result3.cutoff <= date.getTime()) {
                val2 = {
                  title: result3.title,
                  messages: filterByCutoff(result3.messages, date)
                };
                const obj5 = {
                  totalChats: 1,
                  currentIndex: 1,
                  currentTitle: val2.title,
                  messagesProcessed: val2.messages.length,
                  phase: "done"
                };
                sendProgress(obj5);
              } else {
                val2 = await collectChatWithinWindow(makeSingleChatProgress({
                  totalChats: 1
                }), opts2.options.exportMedia || opts2.options.exportAudio, date);
              }
              if (!val2.messages || val2.messages.length === 0) {
                const obj5 = {
                  totalChats: 1,
                  currentIndex: 1,
                  currentTitle: val2.title,
                  messagesProcessed: 0,
                  phase: flag ? "cancelled" : "done"
                };
                sendProgress(obj5);
                arg2({
                  ok: true,
                  type: "EXPORTED",
                  summary: "\"" + val2.title + "\" has no messages in the " + describeWindow(opts2.options) + " â€” nothing exported."
                });
                return;
              }
              await exportAndDownloadChat([val2], opts2.options);
              const obj3 = {
                totalChats: 1,
                currentIndex: 1,
                currentTitle: val2.title,
                messagesProcessed: val2.messages.length,
                phase: flag ? "cancelled" : "done"
              };
              sendProgress(obj3);
              const obj4 = {
                ok: true,
                type: "EXPORTED",
                summary: "Done successfully â€” exported \"" + val2.title + "\" (" + val2.messages.length + " messages)."
              };
              arg2(obj4);
              return;
            }
          case "EXPORT_CHATS":
            {
              flag = false;
              let val = !!opts2.options.exportMedia || !!opts2.options.exportAudio;
              let n5 = 900000;
              let list2 = [];
              let list3 = [];
              let date = getCutoffDate(opts2.options);
              let result3 = date.getTime();
              for (let val8 of opts2.ids) {
                let result7 = map5.get(normalizeTitleKey(val8));
                if (result7 && Date.now() - result7.cachedAt < n5 && (result7.hasMedia || !val) && result7.cutoff != null && result7.cutoff <= result3) {
                  list3.push({
                    id: val8,
                    title: result7.title,
                    messages: filterByCutoff(result7.messages, date)
                  });
                } else {
                  list2.push(val8);
                }
              }
              const obj3 = {
                totalChats: opts2.ids.length,
                currentIndex: list3.length
              };
              let val2 = list2.length > 0 ? await exportChatsSequentially(list2, makeSingleChatProgress(obj3), val, date) : [];
              let val3 = val2.skipped || [];
              let result4 = Array.prototype.slice.call(val2);
              let result5 = new Array(result4.length).fill(false);
              let fn = arg3 => {
                for (let i2 = 0; i2 < result4.length; i2++) {
                  if (!result5[i2] && result4[i2].reqId === arg3) {
                    result5[i2] = true;
                    return result4[i2];
                  }
                }
                let title = normalizeTitleKey(arg3);
                for (let i2 = 0; i2 < result4.length; i2++) {
                  if (!result5[i2] && normalizeTitleKey(result4[i2].title) === title) {
                    result5[i2] = true;
                    return result4[i2];
                  }
                }
                return null;
              };
              let list4 = [];
              let list5 = [];
              for (let val8 of opts2.ids) {
                let result7 = list3.find(arg3 => arg3.id === val8);
                if (result7) {
                  const obj5 = {
                    title: result7.title || val8,
                    messages: result7.messages || []
                  };
                  list4.push(obj5);
                  continue;
                }
                let result8 = fn(val8);
                if (result8) {
                  const obj5 = {
                    title: result8.title || val8,
                    messages: result8.messages || []
                  };
                  list4.push(obj5);
                } else if (!val3.some(arg3 => arg3.id === val8)) {
                  list5.push(val8);
                }
              }
              for (let i2 = 0; i2 < result4.length; i2++) {
                if (!result5[i2] && result4[i2].messages && result4[i2].messages.length > 0) {
                  result5[i2] = true;
                  list4.push({
                    title: result4[i2].title || result4[i2].reqId || "Chat",
                    messages: result4[i2].messages
                  });
                }
              }
              let filtered2 = list4.filter(chat2 => !chat2.messages || chat2.messages.length === 0);
              list4 = list4.filter(chat2 => chat2.messages && chat2.messages.length > 0);
              let result6 = list4.reduce((arg3, chat2) => arg3 + chat2.messages.length, 0);
              if (list4.length > 0) {
                if (opts2.mode === "combined") {
                  await exportAndDownloadAllChats(list4, opts2.options);
                } else {
                  await exportAndDownloadChat(list4, opts2.options);
                }
              }
              const obj4 = {
                totalChats: opts2.ids.length,
                currentIndex: list4.length,
                currentTitle: "",
                messagesProcessed: result6,
                phase: flag ? "cancelled" : "done"
              };
              sendProgress(obj4);
              let val4 = val3.length > 0 ? " Skipped " + val3.length + " chat" + (val3.length > 1 ? "s" : "") + " that couldn't be opened (" + val3.map(chat2 => chat2.title).join(", ") + ")." : "";
              let val5 = list3.length > 0 ? " (" + list3.length + " loaded instantly from cache.)" : "";
              let val6 = filtered2.length > 0 ? " Skipped " + filtered2.length + " chat" + (filtered2.length > 1 ? "s" : "") + " with no messages in the " + describeWindow(opts2.options) + "." : "";
              let val7 = list5.length > 0 ? " Could not read " + list5.length + " chat" + (list5.length > 1 ? "s" : "") + " (" + list5.join(", ") + ") â€” try again with WhatsApp Web in the foreground." : "";
              arg2({
                ok: true,
                type: "EXPORTED",
                summary: (list4.length === 0 ? "No chats had messages in the " + describeWindow(opts2.options) + " â€” nothing exported." : opts2.mode === "combined" ? "Done successfully â€” exported " + list4.length + " chat" + (list4.length > 1 ? "s" : "") + " (" + result6 + " messages) into one combined file." : "Done successfully â€” exported " + list4.length + " chat" + (list4.length > 1 ? "s" : "") + " (" + result6 + " messages) as separate files.") + val5 + val6 + val7 + val4,
                skipped: val3
              });
              return;
            }
          case "PRELOAD_CHATS":
            {
              flag = false;
              let val = !!opts2.options && (!!opts2.options.exportMedia || !!opts2.options.exportAudio);
              let val2 = opts2.ids && opts2.ids.length ? opts2.ids : (await runFullExport()).map(arg3 => arg3.id);
              let date = getCutoffDate(opts2.options);
              let result3 = date.getTime();
              let n5 = 0;
              let el2 = val2.length;
              let list2 = [];
              for (let i2 = 0; i2 < val2.length && !flag; i2++) {
                let val3 = val2[i2];
                let result4 = map5.get(normalizeTitleKey(val3));
                if (result4 && Date.now() - result4.cachedAt < 900000 && (result4.hasMedia || !val) && result4.cutoff != null && result4.cutoff <= result3) {
                  n5 += 1;
                  const obj5 = {
                    totalChats: el2,
                    currentIndex: i2,
                    currentTitle: val3,
                    messagesProcessed: n5,
                    phase: "loading"
                  };
                  sendProgress(obj5);
                  continue;
                }
                try {
                  await openChatByTitle(val3);
                  const obj5 = {
                    totalChats: el2,
                    currentIndex: i2
                  };
                  await collectChatWithinWindow(makeSingleChatProgress(obj5), val, date, val3);
                  n5 += 1;
                } catch (e3) {
                  list2.push({
                    id: val3,
                    title: val3,
                    error: e3 instanceof Error ? e3.message : String(e3)
                  });
                }
                const obj4 = {
                  totalChats: el2,
                  currentIndex: i2,
                  currentTitle: val3,
                  messagesProcessed: n5,
                  phase: "loading"
                };
                sendProgress(obj4);
              }
              const obj3 = {
                totalChats: el2,
                currentIndex: el2,
                currentTitle: "",
                messagesProcessed: n5,
                phase: flag ? "cancelled" : "done"
              };
              sendProgress(obj3);
              arg2({
                ok: true,
                type: "EXPORTED",
                summary: "Preloaded " + n5 + " of " + el2 + " chat" + (el2 === 1 ? "" : "s") + " (" + (getWindowDays(opts2.options) <= 1 ? "last 24 hours" : "last " + getWindowDays(opts2.options) + " days") + "). Export will now be instant for these." + (list2.length ? " Skipped " + list2.length + "." : ""),
                skipped: list2
              });
              return;
            }
          case "CANCEL":
            flag = true;
            arg2({
              ok: true,
              type: "PONG"
            });
            return;
        }
      } catch (e3) {
        arg2({
          ok: false,
          error: e3 instanceof Error ? e3.message : String(e3)
        });
      }
    })();
    return true;
  });
  (function () {
    function extractDurationText(row) {
      try {
        var text = row.innerText || row.textContent || "";
        var m = text.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
        if (m) {
          return m[1];
        }
      } catch (e) {}
      return undefined;
    }
    window.__lovDur__ = extractDurationText;
  })();
  var __LOV_WIN__ = null;
  var __LOV_SKEW__ = 120000;
  function __lovWindowFor(__lovOpts) {
    var n = getWindowDays(__lovOpts);
    var end = Date.now() + __LOV_SKEW__;
    var start;
    if (n <= 1) {
      start = Date.now() - 86400000;
    } else {
      var d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - (n - 1));
      start = d.getTime();
    }
    return {
      start: start,
      end: end,
      days: n
    };
  }
  getCutoffDate = function (__lovOpts) {
    var w = __lovWindowFor(__lovOpts);
    __LOV_WIN__ = w;
    return new Date(w.start);
  };
  function __lovEndFor(startMs) {
    if (__LOV_WIN__ && Math.abs(__LOV_WIN__.start - startMs) < 1000) {
      return __LOV_WIN__.end;
    }
    return Date.now() + __LOV_SKEW__;
  }
  function __lovParseDurationText(t) {
    if (!t) {
      return null;
    }
    t = String(t).trim();
    var m = t.match(/^(\d{1,2}):([0-5]\d)(?::([0-5]\d))?$/);
    if (m) {
      if (m[3] !== undefined) {
        return +m[1] * 3600 + +m[2] * 60 + +m[3];
      } else {
        return +m[1] * 60 + +m[2];
      }
    }
    var secs = 0;
    var hit = false;
    var r;
    if (r = t.match(/(\d+)\s*(?:h|hr|hrs|hour|hours)\b/i)) {
      secs += +r[1] * 3600;
      hit = true;
    }
    if (r = t.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\b/i)) {
      secs += +r[1] * 60;
      hit = true;
    }
    if (r = t.match(/(\d+)\s*(?:s|sec|secs|second|seconds)\b/i)) {
      secs += +r[1];
      hit = true;
    }
    if (hit) {
      return secs;
    } else {
      return null;
    }
  }
  function __lovFmtDuration(secs) {
    if (secs == null || !isFinite(secs) || secs < 0) {
      return null;
    }
    secs = Math.round(secs);
    var h = Math.floor(secs / 3600);
    var m = Math.floor(secs % 3600 / 60);
    var s = secs % 60;
    function p2(v) {
      if (v < 10) {
        return "0" + v;
      } else {
        return "" + v;
      }
    }
    if (h > 0) {
      return h + ":" + p2(m) + ":" + p2(s);
    } else {
      return m + ":" + p2(s);
    }
  }
  function __lovDurationCandidates(row) {
    var out = [];
    try {
      var nodes = row.querySelectorAll("span,div");
      for (var i = 0; i < nodes.length; i++) {
        var n = nodes[i];
        if (n.firstElementChild) {
          continue;
        }
        var t = (n.textContent || "").trim();
        if (!t || t.length > 12) {
          continue;
        }
        if (/^\d{1,2}:[0-5]\d(?::[0-5]\d)?$/.test(t)) {
          out.push({
            node: n,
            text: t
          });
        }
      }
    } catch (e) {}
    return out;
  }
  function __lovClockToken(row) {
    try {
      var host = row.querySelector("[data-pre-plain-text]") || row.closest("[data-pre-plain-text]");
      var raw = host ? host.getAttribute("data-pre-plain-text") || "" : "";
      var m = raw.match(/(\d{1,2}:[0-5]\d(?::[0-5]\d)?)/);
      if (m) {
        return m[1];
      } else {
        return null;
      }
    } catch (e) {
      return null;
    }
  }
  function __lovVoiceDuration(row) {
    var clock = __lovClockToken(row);
    var cands = __lovDurationCandidates(row);
    var i;
    var c;
    for (i = 0; i < cands.length; i++) {
      c = cands[i];
      if (c.text === clock) {
        continue;
      }
      try {
        if (c.node.closest("[data-icon='audio-play'],[data-icon='audio-pause'],[data-icon='ptt-status'],[aria-label*='Voice message'],[role='application']")) {
          return __lovParseDurationText(c.text);
        }
      } catch (e) {}
    }
    for (i = 0; i < cands.length; i++) {
      if (cands[i].text !== clock) {
        return __lovParseDurationText(cands[i].text);
      }
    }
    try {
      var a = row.querySelector("audio");
      if (a && isFinite(a.duration) && a.duration > 0) {
        return Math.round(a.duration);
      }
    } catch (e) {}
    return null;
  }
  // CSR v4.5: accept only an actual call EVENT bubble, never the call button
  // in a group/chat header or a message mentioning the word "call".
  // Full call metadata may not be exposed by WhatsApp Web.
  // CSR v4.9: explicit event evidence, scoped to a *single* conversation
  // message. A generic icon or ordinary text saying "call me" is not a call.
  var __LOV_CALL_ICON__ = "[data-icon='call-incoming'],[data-icon='call-outgoing'],[data-icon='call-missed'],[data-icon='call-rejected'],[data-icon='status-call'],[data-icon='video-call'],[data-icon='call-video'],[data-icon='voice-call']";
  var __LOV_CALL_TEXT__ = /(?:\b(?:missed|incoming|outgoing|voice|video|group)\s+call\b|\bcall\s+(?:ended|declined|rejected|not\s+answered|back|duration)\b|\byou\s+missed\s+(?:a\s+)?call\b|\b(?:no\s+answer|unanswered)\b)/i;
  function __lovIsCallRow(row) {
    try {
      if (!row || typeof row.querySelector !== "function") {
        return false;
      }
      var definite = !!row.matches?.(".message-in, .message-out, [data-testid=\"call-event\"], [data-testid=\"call-log-message\"], [data-testid=\"call-message\"]");
      var hasMessage = definite || !!row.querySelector("[data-pre-plain-text], [data-testid=\"msg-container\"]") || !!row.matches?.("[role=\"row\"]") && !!row.querySelector(__LOV_CALL_ICON__);
      if (!hasMessage) {
        return false;
      }
      // Exclude conversation-pane ancestors containing multiple chat bubbles.
      if (row.querySelectorAll && row.querySelectorAll("[data-testid=\"msg-container\"]").length > 1) {
        return false;
      }
      var raw = String(row.innerText || row.textContent || "").replace(/\s+/g, " ").trim();
      if (!raw || raw.length > 240) {
        return false;
      }
      var hasIcon = !!row.querySelector(__LOV_CALL_ICON__);
      // Current WhatsApp (verified live, Nov 2026) exposes the call glyph as an svg
      // aria-label/title like "ic-phone-callback-filled" / "ic-video-*", NOT a
      // data-icon, so __LOV_CALL_ICON__ misses it. Detect those glyph names too.
      if (!hasIcon) {
        var glyphs = row.querySelectorAll("[aria-label], svg title, title");
        for (var gi = 0; gi < glyphs.length && gi < 30; gi++) {
          var gl = String(glyphs[gi].getAttribute?.("aria-label") || glyphs[gi].textContent || "");
          if (/\bic-(?:phone|video|call)[\w-]*\b/i.test(gl)) {
            hasIcon = true;
            break;
          }
        }
      }
      var eventMarker = !!row.matches?.("[data-testid=\"call-event\"], [data-testid=\"call-log-message\"], [data-testid=\"call-message\"]") || !!row.querySelector("[data-testid=\"call-event\"], [data-testid=\"call-log-message\"], [data-testid=\"call-message\"]");
      var hasDpt = !!row.querySelector("[data-pre-plain-text]");
      // Structured WhatsApp call bubble sometimes renders simply "Call" or
      // "Voice call" with a clock. Require a distinctive icon or event marker.
      if ((eventMarker || hasIcon) && (__LOV_CALL_TEXT__.test(raw) || /^call(?:\s+(?:at\s+)?\d{1,2}:[0-5]\d\s*(?:am|pm)?)?$/i.test(raw))) {
        return true;
      }
      // Current WhatsApp renders a call EVENT as a plain conv-msg system bubble with
      // NO data-pre-plain-text (e.g. "Voice call · Accepted on another device"). A real
      // text message that merely mentions a call ALWAYS has data-pre-plain-text, so the
      // absence of it on a single-bubble row whose text matches the call wording
      // reliably marks a genuine call event.
      if (!hasDpt && __LOV_CALL_TEXT__.test(raw)) {
        return true;
      }
      // Legacy: call wording inside a definite message bubble.
      if (!definite && !hasDpt) {
        return false;
      }
      return __LOV_CALL_TEXT__.test(raw);
    } catch (_) {
      return false;
    }
  }
  function __lovCallInfo(row) {
    var t = "";
    try {
      t = (row.innerText || row.textContent || "").trim();
    } catch (e) {}
    var lower = t.toLowerCase();
    var kind = /video/i.test(t) || row.querySelector("[data-icon='video-call'],[data-icon='call-video']") ? "video" : "voice";
    var direction = "unknown";
    if (row.querySelector("[data-icon='call-outgoing']")) {
      direction = "outgoing";
    } else if (row.querySelector("[data-icon='call-incoming']")) {
      direction = "incoming";
    } else if (row.querySelector("[data-icon='call-missed'],[data-icon='call-rejected']")) {
      direction = "missed";
    } else if (/missed/.test(lower)) {
      direction = "missed";
    } else if (row.classList && row.classList.contains("message-out")) {
      direction = "outgoing";
    } else if (row.classList && row.classList.contains("message-in")) {
      direction = "incoming";
    }
    // Current WhatsApp call bubbles carry neither call-direction icons nor
    // message-in/out classes. Fall back to the same reliable per-row signals used
    // for chat messages: the directional tail icon, then the "You:" sender label.
    if (direction === "unknown") {
      if (row.querySelector?.("[data-icon=\"tail-out\"]")) {
        direction = "outgoing";
      } else if (row.querySelector?.("[data-icon=\"tail-in\"]")) {
        direction = "incoming";
      } else {
        try {
          var al = row.querySelectorAll?.("[aria-label]") || [];
          for (var di = 0; di < al.length && di < 24; di++) {
            var mm = String(al[di].getAttribute("aria-label") || "").match(/^(.{1,40}):$/);
            if (mm) {
              direction = mm[1].trim() === "You" ? "outgoing" : "incoming";
              break;
            }
          }
        } catch (_) {}
      }
    }
    var missed = /\b(missed|no answer|unanswered|declined|rejected)\b/i.test(lower) || direction === "missed" || !!row.querySelector("[data-icon='call-missed'],[data-icon='call-rejected']");
    var clock = __lovClockToken(row);
    var secs = null;
    var cands = __lovDurationCandidates(row);
    for (var i = 0; i < cands.length; i++) {
      if (cands[i].text !== clock) {
        secs = __lovParseDurationText(cands[i].text);
        break;
      }
    }
    if (secs == null) {
      var w = t.match(/(\d+\s*(?:h|hr|hrs|hour|hours)\s*)?(\d+\s*(?:m|min|mins|minute|minutes)\s*)?(\d+\s*(?:s|sec|secs|second|seconds))?/i);
      if (w && w[0] && w[0].trim()) {
        secs = __lovParseDurationText(w[0]);
      }
    }
    // Some WhatsApp builds expose duration in an aria-label/title rather
    // than as a leaf text node. Use only explicit duration labels: NEVER
    // interpret the call's clock time as a length.
    if (secs == null && !missed) {
      try {
        var candidates = [t].concat(Array.from(row.querySelectorAll("[aria-label],[title]")).slice(0, 40).flatMap(function (el) {
          return [el.getAttribute("aria-label"), el.getAttribute("title")];
        }));
        for (var ci = 0; ci < candidates.length; ci++) {
          var raw = String(candidates[ci] || "");
          var explicit = raw.match(/(?:call\s+)?duration\s*[:：-]?\s*(\d{1,2}:[0-5]\d(?::[0-5]\d)?|(?:\d+\s*(?:hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)\s*){1,3})/i);
          if (explicit) {
            secs = __lovParseDurationText(explicit[1]);
            if (secs != null) {
              break;
            }
          }
        }
      } catch (e) {}
    }
    if (missed) {
      secs = 0;
    }
    return {
      direction: direction === "missed" ? "missed" : direction,
      kind: kind,
      connected: !missed && secs != null && secs > 0,
      seconds: secs == null ? null : secs
    };
  }
  var __lovMediaKind__ = detectMediaType;
  detectMediaType = function (row) {
    if (__lovIsCallRow(row)) {
      return "call";
    }
    return __lovMediaKind__(row);
  };
  /* CSR v4.1: WhatsApp's compact PTT players do not always expose the old
     audio-play icon. Recognize their structured play/waveform controls before
     falling back to the image detector (a voice note can contain a photo avatar).
     This only identifies audio placeholders; it does NOT fetch media inline. */
  function __csrIsVoiceBubble(row) {
    if (!row || typeof row.querySelector !== "function") {
      return false;
    }
    try {
      if (row.querySelector("audio, [data-icon=\"ptt-play\"], [data-icon=\"ptt-pause\"], [data-icon=\"audio-play\"], [data-icon=\"audio-pause\"], [data-icon=\"ptt-status\"], [data-icon=\"ptt-status-start\"], [data-testid=\"ptt-play\"], [data-testid=\"audio-player\"], [data-testid=\"ptt-player\"], [data-testid*=\"voice-note\"], [data-testid*=\"audio-player\"], [data-testid*=\"audio-msg\"], [data-testid*=\"ptt\"], [data-testid*=\"voice-player\"], [data-icon=\"audio-msg\"], [data-icon=\"ptt-download\"], [aria-label*=\"voice message\" i], [aria-label*=\"voice note\" i], [aria-label*=\"play audio\" i], [aria-label*=\"play voice\" i]")) {
        return true;
      }
      // New WhatsApp waveform player variants may use anonymous SVG buttons.
      // Require waveform + play/pause control + a duration token together so a
      // regular image or a chat header never gets mislabeled as a voice note.
      var waveform = row.querySelector("[data-testid*=\"waveform\"], [data-testid*=\"audio-wave\"], [class*=\"waveform\"], [class*=\"audio-wave\"], [aria-label*=\"audio waveform\" i]");
      // v4.10: In the verified Nov-2026 WhatsApp DOM, a 0:03 voice bubble
      // has a <canvas> waveform in its own msg-container; neither a PTT
      // icon nor a class containing "waveform" is present. Do not scan the
      // conversation pane: this function only receives a single message row.
      var canvasWaveform = row.querySelector("canvas");
      if (!waveform && !canvasWaveform) {
        return false;
      }
      var player = row.querySelector("button, [role=\"button\"], [data-icon*=\"play\"], [data-icon*=\"pause\"]");
      // The same WhatsApp build can render the Play triangle as a bare SVG
      // rather than a semantic button. A canvas alone is not sufficient.
      if (!player && canvasWaveform) {
        player = row.querySelector("svg");
      }
      if (!player) {
        return false;
      }
      var txt = String(row.innerText || row.textContent || "");
      // Preserve the original v4.1 named-waveform behavior. The stricter
      // clock-vs-duration check below is only for new anonymous canvases.
      if (waveform) {
        return /(?:^|\s)\d{1,2}:\d{2}(?=\s|$)/.test(txt);
      }
      // WhatsApp also renders message CLOCK timestamps (e.g. 9:21 PM).
      // Reject clock-only text: the voice must contain a separate MM:SS
      // duration that is not directly followed by AM/PM.
      var tokens = /(?:^|\s)(\d{1,2}:[0-5]\d)(?=\s|$)/g;
      var match;
      while ((match = tokens.exec(txt)) !== null) {
        var after = txt.slice(match.index + match[0].length);
        if (!/^\s*(?:am|pm)\b/i.test(after)) {
          return true;
        }
      }
      return false;
    } catch (_) {
      return false;
    }
  }
  var __csrMediaBeforeVoicePatch = detectMediaType;
  detectMediaType = function (row) {
    if (__lovIsCallRow(row)) {
      return "call";
    }
    if (__csrIsVoiceBubble(row)) {
      return "voice";
    }
    return __csrMediaBeforeVoicePatch(row);
  };
  // CSR v4.5: Never scan arbitrary div[role=row]/div[data-id] for calls.
  // That sweep included group headers and duplicated actual message wrappers.
  // The core message-row reader already covers real call event bubbles.
  function __lovDividerMidnight(row, order) {
    try {
      if (row.querySelector("[data-pre-plain-text]")) {
        return null;
      }
      var t = (row.innerText || row.textContent || "").trim();
      if (!t || t.length > 24) {
        return null;
      }
      if (!__lovLooksLikeStamp(t)) {
        return null;
      }
      if (__LOV_TIME_RE.test(t)) {
        return null;
      }
      var d = __lovLabelToDate(t, order);
      if (!d) {
        return null;
      }
      var m = new Date(d.getTime());
      m.setHours(0, 0, 0, 0);
      return m.getTime();
    } catch (e) {
      return null;
    }
  }
  function __csrTrustedMessageId(row) {
    // A trustworthy WhatsApp message id is either the legacy serialized form
    // (true_/false_<chat>@c.us_<HEX>) OR, in the current build (verified live,
    // Nov 2026), the bare uppercase-hex message id exposed on data-id /
    // data-testid="conv-msg-<HEX>" (e.g. ACE35E5AFAC83EB2A263D388FF64AC1A or the
    // shorter outgoing 3EB0... ids). Accepting the bare id is essential: without
    // a source id the backend cannot locate the message to download voice media.
    function isWaMsgId(v) {
      return /^(?:true|false)_[^\s|]{6,}$/i.test(v) || /^[0-9A-F]{18,40}$/.test(v);
    }
    var id = "";
    try {
      id = __wceFindDataId(row) || "";
    } catch (_) {}
    if (isWaMsgId(id)) {
      return id;
    }
    // The current WhatsApp build can place the ID on a bubble descendant.
    try {
      var items = row.querySelectorAll?.("[data-id],[data-testid^=\"conv-msg-\"]") || [];
      for (var i = 0; i < items.length && i < 12; i++) {
        var v = items[i].getAttribute("data-id") || String(items[i].getAttribute("data-testid") || "").replace(/^conv-msg-/, "");
        if (isWaMsgId(v)) {
          return v;
        }
      }
    } catch (_) {}
    return "";
  }
  // v4.7: Directions are a three-state classification until supported by
  // message-local evidence. A missing marker is NOT proof of an incoming chat.
  function __csrDirectionEvidence(row) {
    var sourceId = __csrTrustedMessageId(row);
    if (/^true_/i.test(sourceId)) {
      return {
        fromMe: true,
        proof: "whatsapp_id"
      };
    }
    if (/^false_/i.test(sourceId)) {
      return {
        fromMe: false,
        proof: "whatsapp_id"
      };
    }

    // Current WhatsApp (verified live, Nov 2026) no longer emits message-in/out
    // classes or true_/false_ data-id prefixes. Each message row instead carries:
    //  (a) a language-independent directional tail icon (tail-out = outgoing,
    //      tail-in = incoming) on the first message of each run, and
    //  (b) a semantic sender aria-label ("You:" for outgoing, "<Sender>:" for
    //      incoming) present on EVERY message, including grouped ones that share
    //      a single tail. Quoted replies expose only "Quoted message" (never a
    //      leaking "You:"), so the first sender-colon label belongs to the row.
    if (row.querySelector?.("[data-icon=\"tail-out\"]")) {
      return {
        fromMe: true,
        proof: "tail_out"
      };
    }
    if (row.querySelector?.("[data-icon=\"tail-in\"]")) {
      return {
        fromMe: false,
        proof: "tail_in"
      };
    }
    // Delivery / read status ticks (clock, single-, double-check) render ONLY on the
    // counselor's OWN outgoing messages -- never on an incoming one. This is the most
    // reliable group signal when tails are absent: in a group only the first message of
    // a run carries a tail, so grouped outgoing replies otherwise fall through to the
    // aria/geometry fallbacks and get mis-read as incoming (the sender/receiver swap).
    // Icon-based, so language-independent. Incoming messages carry no status icon.
    if (row.querySelector?.("[data-icon=\"msg-dblcheck\"],[data-icon=\"msg-check\"],[data-icon=\"msg-time\"]")) {
      return {
        fromMe: true,
        proof: "status_tick"
      };
    }
    try {
      var ariaNodes = row.querySelectorAll?.("[aria-label]") || [];
      for (var ai = 0; ai < ariaNodes.length && ai < 24; ai++) {
        var m = String(ariaNodes[ai].getAttribute("aria-label") || "").match(/^(.{1,40}):$/);
        if (m) {
          return {
            fromMe: m[1].trim() === "You",
            proof: "aria_sender"
          };
        }
      }
    } catch (_) {}

    // WhatsApp's layout can put the in/out class on the outer message wrapper,
    // not the currently sampled voice player. Inspect only nearest wrappers.
    var cursor = row;
    for (var n = 0; n < 9 && cursor; n++, cursor = cursor.parentElement) {
      if (cursor.classList?.contains("message-out")) {
        return {
          fromMe: true,
          proof: "message_out_wrapper"
        };
      }
      if (cursor.classList?.contains("message-in")) {
        return {
          fromMe: false,
          proof: "message_in_wrapper"
        };
      }
      if (cursor.id === "main" || cursor.classList?.contains("copyable-area")) {
        break;
      }
    }
    // Some builds pass an outer row containing one inner bubble wrapper.
    var outgoing = row.querySelector?.(".message-out");
    var incoming = row.querySelector?.(".message-in");
    if (!!outgoing !== !!incoming) {
      return {
        fromMe: !!outgoing,
        proof: "inner_message_wrapper"
      };
    }

    // A final *conservative* layout fallback for builds without message
    // classes/IDs: WhatsApp lays out narrow incoming bubbles to the left and
    // outgoing ones to the right. Never use screen geometry when it is unclear.
    try {
      var viewport = document.querySelector("#main .copyable-area") || document.querySelector("#main");
      var vr = viewport?.getBoundingClientRect?.();
      var candidate = row.querySelector?.("[data-testid=\"msg-container\"], [data-pre-plain-text], [data-testid*=\"audio-player\"], .copyable-text") || row;
      var cr = candidate.getBoundingClientRect?.();
      if (vr && cr && vr.width > 350 && cr.width > 45 && cr.width < vr.width * 0.66 && cr.left >= vr.left - 12 && cr.right <= vr.right + 12) {
        var relative = ((cr.left + cr.right) / 2 - vr.left) / vr.width;
        if (relative >= 0.71) {
          return {
            fromMe: true,
            proof: "right_aligned_bubble"
          };
        }
        if (relative <= 0.29) {
          return {
            fromMe: false,
            proof: "left_aligned_bubble"
          };
        }
      }
    } catch (_) {}
    return {
      fromMe: null,
      proof: "unknown"
    };
  }
  function __csrOutgoingRow(row) {
    return __csrDirectionEvidence(row).fromMe === true;
  }
  function __lovStampMs(msg, order) {
    try {
      var d = resolveMessageDate(msg, order);
      if (d) {
        return d.getTime();
      }
      var alt = resolveMessageDate(msg, order === "MDY" ? "DMY" : "MDY");
      if (alt) {
        return alt.getTime();
      }
    } catch (e) {}
    return null;
  }
  scanRenderedRows = function () {
    var out = [];
    var order;
    try {
      order = __lovDateOrder();
    } catch (e) {
      order = "DMY";
    }
    var rows = getMessageRows();
    var dayMs = null;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var div = __lovDividerMidnight(row, order);
      if (div != null) {
        dayMs = div;
        continue;
      }
      var isCall = __lovIsCallRow(row);
      var system = isCall ? false : isSystemRow(row);
      var fromMe = __csrOutgoingRow(row);
      var parsed = parseStampAndSender(row);
      var stamp = parsed.timestamp;
      var sender = parsed.sender;
      var media = system ? undefined : detectMediaType(row);
      var text = extractSelectableText(row);
      if (!text && !media && !system) {
        continue;
      }
      var msg = {
        timestamp: stamp,
        sender: sender || (fromMe ? "You" : ""),
        fromMe: fromMe,
        text: system ? (row.innerText ?? "").trim() : text,
        system: system,
        media: media,
        mediaUrl: media && media !== "call" ? getMediaUrl(row) : undefined,
        mediaDuration: undefined
      };
      if (media === "voice" || media === "audio") {
        var vs = __lovVoiceDuration(row);
        if (vs != null) {
          msg.durationSeconds = vs;
          msg.mediaDuration = __lovFmtDuration(vs);
        }
      } else if (media === "call") {
        var ci = __lovCallInfo(row);
        msg.call = ci;
        msg.system = false;
        if (ci.seconds != null) {
          msg.durationSeconds = ci.seconds;
          msg.mediaDuration = __lovFmtDuration(ci.seconds);
        }
        msg.text = "";
      }
      var ts = __lovStampMs(msg, order);
      if (ts == null && dayMs != null) {
        var mins = null;
        try {
          mins = __csrMsgMins(media, stamp, row, msg.mediaDuration);
        } catch (e) {}
        ts = mins != null ? dayMs + mins * 60000 : dayMs;
      }
      msg.tsMs = ts;
      if (ts != null) {
        dayMs = new Date(ts).setHours(0, 0, 0, 0);
      }
      var key;
      try {
        key = row.getAttribute("data-id") || row.querySelector("[data-id]") && row.querySelector("[data-id]").getAttribute("data-id") || null;
      } catch (e) {
        key = null;
      }
      if (!key) {
        key = buildSyntheticKey(row, msg);
      }
      out.push({
        key: key,
        message: msg
      });
    }
    return out;
  };
  var __LOV_LAST_STATS__ = null;
  filterByCutoff = function (list, startDate) {
    if (!startDate) {
      return list;
    }
    var startMs = startDate.getTime();
    var endMs = __lovEndFor(startMs);
    var arr = list.slice();
    var order;
    try {
      order = detectDateOrder(arr);
    } catch (e) {
      order = "DMY";
    }
    var i;
    var ts = [];
    for (i = 0; i < arr.length; i++) {
      var v = arr[i] && arr[i].tsMs != null ? arr[i].tsMs : __lovStampMs(arr[i], order);
      ts[i] = v == null || !isFinite(v) ? null : v;
    }
    var last = null;
    for (i = 0; i < ts.length; i++) {
      if (ts[i] == null) {
        ts[i] = last;
      } else {
        last = ts[i];
      }
    }
    var next = null;
    for (i = ts.length - 1; i >= 0; i--) {
      if (ts[i] == null) {
        ts[i] = next;
      } else {
        next = ts[i];
      }
    }
    // Clock-skew guard. Message times come from WhatsApp's own date labels, so
    // they are real-time correct even when the local PC clock is wrong. The
    // future ceiling (endMs) is derived from Date.now(); if the clock LAGS real
    // time, that ceiling can fall BEFORE a chat's genuine recent messages and
    // wrongly discard them as "future" -- the "No extractable messages" report
    // on chats that plainly have recent texts/voices. Never let the ceiling sit
    // below the newest message actually present: anchor it to that message plus
    // a day. This only ever RAISES the ceiling, so it keeps more real messages
    // and never drops any that the old bound would have kept.
    var __csrMaxTs = null;
    for (i = 0; i < ts.length; i++) {
      if (ts[i] != null && isFinite(ts[i]) && (__csrMaxTs == null || ts[i] > __csrMaxTs)) {
        __csrMaxTs = ts[i];
      }
    }
    if (__csrMaxTs != null && __csrMaxTs + 86400000 > endMs) {
      endMs = __csrMaxTs + 86400000;
    }
    var kept = [];
    var unknown = 0;
    for (i = 0; i < arr.length; i++) {
      if (ts[i] == null) {
        unknown++;
        kept.push(arr[i]);
        continue;
      }
      arr[i].tsMs = ts[i];
      if (ts[i] >= startMs && ts[i] <= endMs) {
        kept.push(arr[i]);
      }
    }
    __LOV_LAST_STATS__ = {
      start: startMs,
      end: endMs,
      scanned: arr.length,
      kept: kept.length,
      undated: unknown
    };
    return kept;
  };
  var __LOV_TRUNCATED__ = false;
  loadBoundedHistory = async function (onProgress, shouldCancel, wantMedia, startDate) {
    var scroller = findMessageScroller();
    if (!scroller) {
      return scanRenderedRows().map(function (e) {
        return e.message;
      });
    }
    var startMs = startDate ? startDate.getTime() : null;
    var seen = new Set();
    var all = [];
    var mediaQueue = [];
    __LOV_TRUNCATED__ = false;
    function harvest(prepend) {
      var fresh = [];
      var batch = scanRenderedRows();
      for (var i = 0; i < batch.length; i++) {
        var e = batch[i];
        if (seen.has(e.key)) {
          // Diagnostics only (off by default): a voice dropped here shares its
          // de-dup key with an earlier message -- the signal that a missed voice
          // is a key COLLISION, not a detection miss.
          if (__csrDbg() && e.message && (e.message.media === 'voice' || e.message.media === 'audio')) {
            __csrDbgLog('dedup-voice', {
              key: String(e.key).slice(0, 64),
              time: e.message.timestamp || '',
              dur: e.message.mediaDuration || ''
            });
          }
          continue;
        }
        seen.add(e.key);
        var m = e.message;
        // Preserve actual WhatsApp message IDs for later voice queue playback.
        // Synthetic deduplication keys contain "|" and must never be sent to
        // the WhatsApp audio resolver.
        if ((m.media === "voice" || m.media === "audio") && !m.sourceMessageId && e.key && String(e.key).length <= 200 && !String(e.key).includes("|")) {
          m.sourceMessageId = String(e.key);
        }
        if ((wantMedia || m.media === "voice") && keepIfInWindow(m, startDate)) {
          mediaQueue.push({
            m: m,
            k: e.key
          });
        }
        fresh.push(m);
      }
      if (fresh.length > 0) {
        if (prepend) {
          all.unshift.apply(all, fresh);
        } else {
          all.push.apply(all, fresh);
        }
      }
      onProgress(all.length);
      return fresh.length;
    }
    function fire() {
      scroller.dispatchEvent(new Event("scroll", {
        bubbles: true
      }));
    }
    async function waitForGrowth(ms) {
      var deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        var n = harvest(true);
        if (n > 0) {
          return n;
        }
        await sleep(40);
      }
      return harvest(true);
    }
    function passedCutoff() {
      if (startMs == null) {
        return false;
      }
      for (var i = 0; i < all.length; i++) {
        var t = all[i].tsMs;
        if (t != null && t < startMs) {
          return true;
        }
      }
      return false;
    }
    function atConversationTop() {
      try {
        if (scroller.scrollTop > 4) {
          return false;
        }
        var t = scroller.innerText || "";
        if (/end-to-end encrypted|Messages and calls are end-to-end|created group|You created this group/i.test(t.slice(0, 400))) {
          return true;
        }
      } catch (e) {}
      return false;
    }
    scroller.scrollTop = scroller.scrollHeight;
    fire();
    var primed = Date.now() + 2500;
    while (getMessageRows().length === 0 && Date.now() < primed) {
      await sleep(25);
    }
    harvest(false);
    var BUDGET_MS = 240000;
    var MAX_IDLE = 8;
    var deadline = Date.now() + BUDGET_MS;
    var idle = 0;
    var lastHeight = -1;
    for (var round = 0; round < 4000; round++) {
      if (shouldCancel()) {
        break;
      }
      if (passedCutoff()) {
        break;
      }
      if (Date.now() > deadline) {
        __LOV_TRUNCATED__ = !passedCutoff();
        break;
      }
      scroller.scrollTop = 0;
      fire();
      var grew = await waitForGrowth(900 + idle * 700);
      if (grew > 0) {
        idle = 0;
        lastHeight = scroller.scrollHeight;
        continue;
      }
      scroller.scrollTop = 40;
      fire();
      await sleep(150);
      scroller.scrollTop = 0;
      fire();
      grew = await waitForGrowth(900 + idle * 700);
      if (grew > 0) {
        idle = 0;
        lastHeight = scroller.scrollHeight;
        continue;
      }
      if (atConversationTop() && scroller.scrollHeight === lastHeight) {
        break;
      }
      idle++;
      lastHeight = scroller.scrollHeight;
      if (idle >= MAX_IDLE) {
        __LOV_TRUNCATED__ = !passedCutoff() && !atConversationTop();
        break;
      }
    }
    if (mediaQueue.length > 0 && !shouldCancel()) {
      var idx = 0;
      async function worker() {
        while (true) {
          var k = idx++;
          if (k >= mediaQueue.length || shouldCancel()) {
            return;
          }
          var m = mediaQueue[k].m;
          if (m.mediaUrl) {
            m.mediaData = await fetchAsDataUrl(m.mediaUrl).catch(function () {
              return undefined;
            });
          } else if (m.media === "voice") {
            m.mediaData = await (window.__lovDlAudio__ ? window.__lovDlAudio__(mediaQueue[k].k) : Promise.resolve()).catch(function () {
              return undefined;
            });
          }
          if (m.media === "voice" && m.durationSeconds == null && m.mediaData) {
            try {
              var probe = await new Promise(function (res) {
                var a = new Audio();
                function done(v) {
                  res(v);
                }
                a.onloadedmetadata = function () {
                  done(isFinite(a.duration) ? a.duration : null);
                };
                a.onerror = function () {
                  done(null);
                };
                setTimeout(function () {
                  done(null);
                }, 4000);
                a.src = m.mediaData;
              });
              if (probe != null) {
                m.durationSeconds = Math.round(probe);
                m.mediaDuration = __lovFmtDuration(m.durationSeconds);
              }
            } catch (e) {}
          }
        }
      }
      await Promise.all(Array.from({
        length: Math.min(6, mediaQueue.length)
      }, worker));
    }
    scroller.scrollTop = scroller.scrollHeight;
    return all;
  };
  obj2.call = "<call>";
  renderMessageBody = function (msg, opts) {
    var parts = [];
    if (msg.media === "call") {
      var c = msg.call || {};
      var label = c.kind === "video" ? "Video call" : "Voice call";
      if (c.direction === "missed") {
        parts.push("[Missed " + label.toLowerCase() + "]");
      } else {
        var dir = c.direction === "outgoing" ? "outgoing" : c.direction === "incoming" ? "incoming" : null;
        var head = label + (dir ? ", " + dir : "");
        parts.push("[" + head + (msg.mediaDuration ? " · " + msg.mediaDuration : " · duration unavailable") + "]");
      }
    } else if (msg.media === "voice" || msg.media === "audio") {
      var kind = msg.media === "audio" ? "Audio" : "Voice message";
      parts.push("[" + kind + (msg.mediaDuration ? " · " + msg.mediaDuration : " · duration unavailable") + "]");
    } else if (msg.media) {
      parts.push(obj2[msg.media] || obj2.unknown);
    }
    if (msg.text) {
      parts.push(msg.text);
    }
    return parts.join(" ").trim();
  };
  function __lovTotals(messages) {
    var t = {
      voiceCount: 0,
      voiceSecs: 0,
      voiceUnknown: 0,
      callCount: 0,
      callSecs: 0,
      missed: 0
    };
    for (var i = 0; i < messages.length; i++) {
      var m = messages[i];
      if (m.media === "voice" || m.media === "audio") {
        t.voiceCount++;
        if (m.durationSeconds != null) {
          t.voiceSecs += m.durationSeconds;
        } else {
          t.voiceUnknown++;
        }
      } else if (m.media === "call") {
        t.callCount++;
        if (m.call && m.call.direction === "missed") {
          t.missed++;
        } else if (m.durationSeconds != null) {
          t.callSecs += m.durationSeconds;
        }
      }
    }
    return t;
  }
  function __lovTotalsBlock(messages) {
    var t = __lovTotals(messages);
    if (0 === 0 && 0 === 0) {
      return "";
    }
    var lines = ["", "--- Voice & call summary ---"];
    if (0 > 0) {
      lines.push("Voice messages: 0  |  total " + (__lovFmtDuration(0) || "0:00") + (0 ? "  (0 without a readable length)" : ""));
    }
    if (0 > 0) {
      lines.push("Calls: 0  |  connected time " + (__lovFmtDuration(0) || "0:00") + (0 ? "  |  missed: 0" : ""));
    }
    return lines.join("\n") + "\n";
  }
  var __lovChatTxt__ = renderChatText;
  renderChatText = function (chat, opts) {
    var base = __lovChatTxt__(chat, opts);
    return base + __lovTotalsBlock(chat.messages || []);
  };
  var __lovManyTxt__ = renderChatsText;
  renderChatsText = function (chats, opts) {
    var out = chats.map(function (c) {
      var body = orderedMessages(c, opts).map(function (m) {
        return formatTextLine(m, opts);
      }).filter(function (s) {
        return s.length > 0;
      });
      return result2 + "\nCHAT: " + c.title + "\n" + result2 + "\n\n" + body.join("\n") + "\n" + __lovTotalsBlock(c.messages || []);
    }).join("\n\n\n");
    return out + "\n\n" + result2 + "\nEND OF EXPORT\n" + result2 + "\n";
  };
  var __lovMakeCtxInner__ = __lovMakeCtx;
  __lovMakeCtx = async function (opts) {
    var ctx = await __lovMakeCtxInner__(opts);
    if (ctx) {
      ctx.stopAfter = 25;
      ctx.minScans = 5;
    }
    return ctx;
  };
  async function collectChatWithinWindow(arg, arg2, arg3, arg4) {
    let val = arg3 || getCutoffDate();
    let val2 = await collectOpenChatMessages(arg, arg2, val);
    val2.messages = filterByCutoff(val2.messages, val);
    let obj3 = {
      title: val2.title,
      messages: val2.messages,
      cachedAt: Date.now(),
      hasMedia: !!arg2,
      cutoff: val.getTime()
    };
    map5.set(normalizeTitleKey(val2.title), obj3);
    if (arg4 && normalizeTitleKey(arg4) && normalizeTitleKey(arg4) !== normalizeTitleKey(val2.title)) {
      map5.set(normalizeTitleKey(arg4), obj3);
    }
    return val2;
  }

  /* ============ WCE-PATCH v1.8.2: filter-bounded, fast multi-chat export ============
   *
   * Four defects fixed, all of them causes of the "export sticks / keeps
   * scrolling up / loads chats outside the filter" report.
   *
   * D1  The active row parser (the scanRenderedRows override) had NO node cache, even
   *     though an earlier revision of the same function did. The loader polls
   *     it every 40ms; each poll re-ran innerText, the media probe, call
   *     detection and voice-duration extraction over EVERY rendered bubble.
   *     Cost grows with messages loaded, so each scroll round gets slower than
   *     the last -- the classic "it froze" profile. Now cached per DOM node.
   *
   * D2  passedCutoff() re-scanned the whole accumulated array every round, and
   *     `all.unshift.apply(all, fresh)` both re-indexed the array on every page
   *     (quadratic) and passed each element as a call argument, which throws
   *     RangeError on a large page. Now: O(1) cutoff via a running minimum, and
   *     append-pages-then-reverse instead of unshift.
   *
   * D3  The cutoff was only tested at the TOP of each round, so after loading
   *     the page that crossed the boundary the loader still paid for another
   *     scroll + wait. And the per-chat ceiling was a flat 240s with MAX_IDLE 8
   *     regardless of filter, so one dead chat stalled every chat behind it.
   *     Now the cutoff is tested immediately after every successful harvest,
   *     and the budget is scaled to the selected range.
   *
   * D4  Chat-list loading used stopAfter=25 (25 consecutive out-of-range rows
   *     before stopping) and admitted rows whose date label could not be parsed
   *     even when they sat well below the in-range boundary. That is what
   *     pulled in chats older than the selected window. Now stopAfter=6, and an
   *     unparseable row below the first out-of-range row is treated as
   *     out-of-range rather than kept.
   */

  /* ---- D1: cache parsed rows against the DOM node ---- */
  var __wceRowCache = new WeakMap();
  function __wceBuildRow(row, order) {
    var div = __lovDividerMidnight(row, order);
    if (div != null) {
      return {
        type: "divider",
        ms: div,
        cacheable: true
      };
    }
    var isCall = __lovIsCallRow(row);
    var system = isCall ? false : isSystemRow(row);
    var direction = __csrDirectionEvidence(row);
    // Unknown evidence falls back to the raw class instead of silently defaulting
    // to incoming (sender/receiver swap); known evidence always wins.
    var fromMe = direction.fromMe === null ? row.classList.contains("message-out") : direction.fromMe;
    var parsed = parseStampAndSender(row);
    var stamp = parsed.timestamp;
    var sender = parsed.sender;
    var media = system ? undefined : detectMediaType(row);
    var text = extractSelectableText(row);
    // Diagnostics only (off by default): when a voice/audio row resolves its
    // direction WITHOUT a WhatsApp true_/false_ id, dump the actual DOM signals
    // so a misattributed voice tells us exactly which marker this build uses
    // (the `icons` list reveals the real tick/tail data-icon names).
    if (__csrDbg() && (media === "voice" || media === "audio")) {
      try {
        __csrDbgLog('vdir', {
          fromMe: direction.fromMe,
          proof: direction.proof || '',
          tailOut: !!row.querySelector('[data-icon="tail-out"]'),
          tailIn: !!row.querySelector('[data-icon="tail-in"]'),
          tick: !!row.querySelector('[data-icon="msg-dblcheck"],[data-icon="msg-check"],[data-icon="msg-time"]'),
          tickLoose: !!row.querySelector('[data-icon*="check"],[data-icon*="status"]'),
          msgOut: row.classList.contains('message-out') || !!row.querySelector('.message-out'),
          msgIn: row.classList.contains('message-in') || !!row.querySelector('.message-in'),
          dur: __lovFmtDuration(__lovVoiceDuration(row) || 0),
          icons: Array.from(row.querySelectorAll('[data-icon]')).slice(0, 16).map(function (n) {
            return n.getAttribute('data-icon');
          }).join(',')
        });
      } catch (e) {}
    }
    if (!text && !media && !system) {
      // Diagnostics only (off by default): a dropped row that carries audio DOM
      // is a voice the detector missed -- the signal that tells us which matcher
      // to extend, instead of loosening detection blindly.
      if (__csrDbg()) {
        try {
          __csrDbgLog('drop', {
            hasAudio: !!row.querySelector('audio'),
            hasCanvas: !!row.querySelector('canvas'),
            hasPtt: !!row.querySelector('[data-icon*="ptt"],[data-icon*="audio"]'),
            hasWave: !!row.querySelector('[class*="wave"],[data-testid*="wave"]'),
            hasPlay: !!row.querySelector('button,[role="button"],[data-icon*="play"]'),
            dataId: (row.querySelector('[data-id]') ? row.querySelector('[data-id]').getAttribute('data-id') || '' : '').slice(0, 44),
            txt: String(row.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 50)
          });
        } catch (e) {}
      }
      return null;
    }
    var msg = {
      timestamp: stamp,
      sender: fromMe ? "You" : sender || "",
      fromMe: fromMe,
      text: system ? (row.innerText ?? "").trim() : text,
      system: system,
      media: media,
      mediaUrl: media && media !== "call" ? getMediaUrl(row) : undefined,
      mediaDuration: undefined
    };
    if (media === "voice" || media === "audio") {
      var vs = __lovVoiceDuration(row);
      if (vs != null) {
        msg.durationSeconds = vs;
        msg.mediaDuration = __lovFmtDuration(vs);
      }
    } else if (media === "call") {
      var ci = __lovCallInfo(row);
      msg.call = ci;
      msg.system = false;
      if (ci.seconds != null) {
        msg.durationSeconds = ci.seconds;
        msg.mediaDuration = __lovFmtDuration(ci.seconds);
      }
      msg.text = "";
    }
    msg.tsMs = __lovStampMs(msg, order);
    var mins = null;
    try {
      mins = __csrMsgMins(media, stamp, row, msg.mediaDuration);
    } catch (e) {}
    var key = null;
    try {
      var idEl = row.querySelector("[data-id]");
      key = row.getAttribute("data-id") || idEl && idEl.getAttribute("data-id") || null;
    } catch (e) {
      key = null;
    }
    if (!key) {
      key = buildSyntheticKey(row, msg);
    }

    // Only freeze a row once WhatsApp has rendered its timestamp; a bubble
    // still hydrating reports an empty stamp and caching that would pin the
    // bad value in place for the rest of the run.
    var sourceId = __csrTrustedMessageId(row);
    // Carry the full WhatsApp ID for ALL messages. Back-end can then resolve
    // text-message direction and deduplicate actual DOM duplicate wrappers.
    if (sourceId && sourceId.length <= 200) {
      msg.sourceMessageId = sourceId;
    }
    // Legacy voice IDs without a direction prefix remain usable for audio lookup,
    // but are never treated as authoritative sender-direction evidence.
    if (!sourceId && (media === "voice" || media === "audio")) {
      var legacyId = __wceFindDataId(row);
      if (legacyId && legacyId.length <= 200 && !legacyId.includes("|")) {
        sourceId = legacyId;
        msg.sourceMessageId = legacyId;
      }
    }
    // Do not freeze a hydrated timestamp with an as-yet-unknown direction.
    return {
      type: "msg",
      key: sourceId || key,
      sourceId: sourceId,
      message: msg,
      minutes: mins,
      // Expose HOW direction was decided so the sequential scan can propagate a
      // reliable group direction onto tail-less voices (see scanRenderedRows).
      dirProof: direction.proof || "",
      dirFromMe: direction.fromMe,
      cacheable: !!stamp && direction.fromMe !== null
    };
  }
  // CSR: Direction signals that identify a message on their own or mark the first
  // message of a WhatsApp group. WhatsApp only draws a tail on the first message
  // of each run and starts a new run (new tail) whenever the sender changes, so
  // every tail-less message between two tails shares the leading tail's direction.
  function __csrReliableDir(proof) {
    return proof === "whatsapp_id" || proof === "tail_out" || proof === "tail_in" || proof === "status_tick";
  }
  // CSR: Pure group-direction step. Given the running group direction and a
  // message's own evidence, return the (possibly updated) group direction and the
  // corrected fromMe. A reliable signal (tail/id/tick) SETS the group direction
  // and is never altered; a voice/audio with only a weak guess INHERITS the group
  // direction; everything else is returned unchanged. groupDir === null means no
  // reliable direction has been seen since the last date divider.
  function __csrGroupCorrect(groupDir, dirProof, dirFromMe, media, fromMe) {
    if (__csrReliableDir(dirProof) && dirFromMe != null) {
      return {
        groupDir: dirFromMe,
        fromMe: fromMe
      };
    }
    if ((media === "voice" || media === "audio") && groupDir != null && fromMe !== groupDir) {
      return {
        groupDir: groupDir,
        fromMe: groupDir
      };
    }
    return {
      groupDir: groupDir,
      fromMe: fromMe
    };
  }
  scanRenderedRows = function () {
    var out = [];
    var order;
    try {
      order = __lovDateOrder();
    } catch (e) {
      order = "DMY";
    }
    var rows = getMessageRows();
    var dayMs = null;
    // Direction of the current WhatsApp group (null = not yet known from a
    // reliable signal). A date divider always begins a new group, so it resets.
    var groupDir = null;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var hit = __wceRowCache.get(row);
      // An audio player may hydrate after its thumbnail/avatar was first
      // rendered as an image. Do not freeze that early classification in cache.
      if (hit && hit.type === "msg" && hit.message && hit.message.media !== "voice" && hit.message.media !== "audio" && __csrIsVoiceBubble(row)) {
        __wceRowCache.delete(row);
        hit = undefined;
      }
      if (hit === undefined) {
        hit = __wceBuildRow(row, order);
        if (hit && hit.cacheable) {
          __wceRowCache.set(row, hit);
        }
      }
      if (!hit) {
        continue;
      }
      if (hit.type === "divider") {
        dayMs = hit.ms;
        groupDir = null;
        continue;
      }
      var msg = hit.message;
      // Group-tail propagation: a reliable per-message/group-leader signal sets
      // the current group's direction; a voice/audio bubble whose OWN direction
      // was only a weak guess (no tail/id/tick) inherits that group direction,
      // instead of being mis-flipped by a bled-in neighbour tail or a stray aria
      // sender label. Only voices are corrected; text and reliably-classified
      // messages are never touched. If no reliable direction has been seen yet
      // (group leader scrolled off), the voice keeps its own best guess.
      var gc = __csrGroupCorrect(groupDir, hit.dirProof, hit.dirFromMe, msg.media, msg.fromMe);
      groupDir = gc.groupDir;
      if (gc.fromMe !== msg.fromMe) {
        msg.fromMe = gc.fromMe;
        msg.sender = gc.fromMe ? "You" : "";
      }
      // Voice assets require a real WhatsApp DOM identifier, not the
      // synthetic timestamp|sender|content key used for deduplication.
      if ((msg.media === "voice" || msg.media === "audio") && !msg.sourceMessageId) {
        var sourceId = String(hit.sourceId || "");
        if (sourceId && sourceId.length <= 200 && !sourceId.includes("|")) {
          msg.sourceMessageId = sourceId;
        }
      }
      // The divider chain is positional, so it is re-applied each pass rather
      // than cached. Assignment is idempotent -- `msg` is the same object the
      // accumulator already holds a reference to.
      if (msg.tsMs == null && dayMs != null) {
        msg.tsMs = hit.minutes != null ? dayMs + hit.minutes * 60000 : dayMs;
      }
      if (msg.tsMs != null) {
        dayMs = new Date(msg.tsMs).setHours(0, 0, 0, 0);
      }
      out.push({
        key: __csrVoiceDedupKey(hit.key, msg.media, hit.minutes, msg.mediaDuration, msg.durationSeconds),
        message: msg
      });
    }
    return out;
  };

  /* ---- D2 + D3: bounded loader that stops at the filter edge ---- */
  loadBoundedHistory = async function (onProgress, shouldCancel, wantMedia, startDate) {
    var scroller = findMessageScroller();
    if (!scroller) {
      return scanRenderedRows().map(function (e) {
        return e.message;
      });
    }
    var startMs = startDate ? startDate.getTime() : null;
    var filtered = startMs != null;
    // Derived from the cutoff itself, not __LOV_WIN__: callers that pass an
    // explicit cutoff down (the multi-chat path does) may not have refreshed
    // that shared state, and a stale 7 there would set a 65s ceiling on a
    // 30-day export.
    var days = filtered ? Math.max(1, Math.round((Date.now() - startMs) / 86400000)) : 0;
    var seen = new Set();
    var pages = []; // pages loaded by scrolling up; newest-loaded last
    var initial = []; // what was on screen when we started
    var mediaQueue = [];
    var total = 0;
    var oldestTs = null; // running minimum -> O(1) cutoff test
    __LOV_TRUNCATED__ = false;
    function harvest(prepend) {
      var fresh = [];
      var batch = scanRenderedRows();
      for (var i = 0; i < batch.length; i++) {
        var e = batch[i];
        if (seen.has(e.key)) {
          // Diagnostics only (off by default): a voice dropped here shares its
          // de-dup key with an earlier message -- the signal that a missed voice
          // is a key COLLISION, not a detection miss.
          if (__csrDbg() && e.message && (e.message.media === 'voice' || e.message.media === 'audio')) {
            __csrDbgLog('dedup-voice', {
              key: String(e.key).slice(0, 64),
              time: e.message.timestamp || '',
              dur: e.message.mediaDuration || ''
            });
          }
          continue;
        }
        seen.add(e.key);
        var m = e.message;
        // Preserve actual WhatsApp message IDs for later voice queue playback.
        // Synthetic deduplication keys contain "|" and must never be sent to
        // the WhatsApp audio resolver.
        if ((m.media === "voice" || m.media === "audio") && !m.sourceMessageId && e.key && String(e.key).length <= 200 && !String(e.key).includes("|")) {
          m.sourceMessageId = String(e.key);
        }
        if (wantMedia && keepIfInWindow(m, startDate)) {
          mediaQueue.push({
            m: m,
            k: e.key
          });
        }
        if (m.tsMs != null && (oldestTs === null || m.tsMs < oldestTs)) {
          oldestTs = m.tsMs;
        }
        fresh.push(m);
      }
      if (fresh.length > 0) {
        if (prepend) {
          pages.push(fresh);
        } else {
          for (var j = 0; j < fresh.length; j++) {
            initial.push(fresh[j]);
          }
        }
        total += fresh.length;
        onProgress(total);
      }
      return fresh.length;
    }
    function assemble() {
      var out = [];
      for (var p = pages.length - 1; p >= 0; p--) {
        var pg = pages[p];
        for (var i = 0; i < pg.length; i++) {
          out.push(pg[i]);
        }
      }
      for (var k = 0; k < initial.length; k++) {
        out.push(initial[k]);
      }
      return out;
    }
    function passedCutoff() {
      return filtered && oldestTs !== null && oldestTs < startMs;
    }
    function fire() {
      scroller.dispatchEvent(new Event("scroll", {
        bubbles: true
      }));
    } // Only re-parse when the pane actually changed. The old version harvested
    // on every 40ms tick whether or not anything had rendered.
    async function waitForGrowth(ms) {
      var n = harvest(true);
      if (n > 0) {
        return n;
      }
      var deadline = Date.now() + ms;
      var baseH = scroller.scrollHeight;
      var baseN = getMessageRows().length;
      while (Date.now() < deadline) {
        await sleep(30);
        if (scroller.scrollHeight !== baseH || getMessageRows().length !== baseN) {
          n = harvest(true);
          if (n > 0) {
            return n;
          }
          baseH = scroller.scrollHeight;
          baseN = getMessageRows().length;
        }
      }
      return harvest(true);
    } // innerText on the whole pane forces a full layout + text serialization,
    // so this is only consulted when the loader is already about to give up.
    function atConversationTop() {
      try {
        if (scroller.scrollTop > 4) {
          return false;
        }
        var t = scroller.innerText || "";
        return /end-to-end encrypted|Messages and calls are end-to-end|created group|You created this group/i.test(t.slice(0, 400));
      } catch (e) {
        return false;
      }
    }
    scroller.scrollTop = scroller.scrollHeight;
    fire();
    var primed = Date.now() + 2500;
    while (getMessageRows().length === 0 && Date.now() < primed) {
      await sleep(25);
    }
    harvest(false);

    // Scale the ceiling to the window actually requested. A 24h export that
    // needs four minutes is not slow, it is broken -- and the old flat 240s
    // ceiling meant every chat behind it waited that out too.
    var BUDGET_MS = filtered ? Math.min(180000, 30000 + Math.max(1, days) * 5000) : 240000;
    var MAX_IDLE = filtered ? 4 : 8;
    var deadline = Date.now() + BUDGET_MS;
    var idle = 0;
    var lastHeight = -1;
    for (var round = 0; round < 4000; round++) {
      if (shouldCancel()) {
        break;
      }
      if (passedCutoff()) {
        break;
      }
      if (Date.now() > deadline) {
        __LOV_TRUNCATED__ = !passedCutoff();
        break;
      }
      var wait = filtered ? 700 + idle * 600 : 900 + idle * 700;
      scroller.scrollTop = 0;
      fire();
      var grew = await waitForGrowth(wait);
      if (grew > 0) {
        idle = 0;
        lastHeight = scroller.scrollHeight;
        if (passedCutoff()) {
          break;
        } // leave the moment the window is covered
        continue;
      }
      scroller.scrollTop = 40;
      fire();
      await sleep(120);
      scroller.scrollTop = 0;
      fire();
      grew = await waitForGrowth(wait);
      if (grew > 0) {
        idle = 0;
        lastHeight = scroller.scrollHeight;
        if (passedCutoff()) {
          break;
        }
        continue;
      }
      idle++;
      var stable = scroller.scrollHeight === lastHeight;
      lastHeight = scroller.scrollHeight;
      if (idle >= MAX_IDLE - 1 && stable && atConversationTop()) {
        break;
      }
      if (idle >= MAX_IDLE) {
        __LOV_TRUNCATED__ = !passedCutoff() && !atConversationTop();
        break;
      }
    }
    if (mediaQueue.length > 0 && !shouldCancel()) {
      var idx = 0;
      async function worker() {
        while (true) {
          var k = idx++;
          if (k >= mediaQueue.length || shouldCancel()) {
            return;
          }
          var m = mediaQueue[k].m;
          if (m.mediaUrl) {
            m.mediaData = await fetchAsDataUrl(m.mediaUrl).catch(function () {
              return undefined;
            });
          } else if (m.media === "voice") {
            m.mediaData = await (window.__lovDlAudio__ ? window.__lovDlAudio__(mediaQueue[k].k) : Promise.resolve()).catch(function () {
              return undefined;
            });
          }
          if (m.media === "voice" && m.durationSeconds == null && m.mediaData) {
            try {
              var probe = await new Promise(function (res) {
                var a = new Audio();
                function done(v) {
                  res(v);
                }
                a.onloadedmetadata = function () {
                  done(isFinite(a.duration) ? a.duration : null);
                };
                a.onerror = function () {
                  done(null);
                };
                setTimeout(function () {
                  done(null);
                }, 4000);
                a.src = m.mediaData;
              });
              if (probe != null) {
                m.durationSeconds = Math.round(probe);
                m.mediaDuration = __lovFmtDuration(m.durationSeconds);
              }
            } catch (e) {}
          }
        }
      }
      await Promise.all(Array.from({
        length: Math.min(6, mediaQueue.length)
      }, worker));
    }
    scroller.scrollTop = scroller.scrollHeight;
    return assemble();
  };

  /* ---- D4: keep chat-list loading inside the selected window ---- */
  var __lovMakeCtxTuned__ = __lovMakeCtx;
  __lovMakeCtx = async function (opts) {
    var ctx = await __lovMakeCtxTuned__(opts);
    if (ctx) {
      // The list is recency-ordered, so a short run of out-of-range rows is
      // already conclusive. 25 was pulling in a screenful of older chats.
      ctx.stopAfter = 6;
      ctx.minScans = 2;
    }
    return ctx;
  };
  __lovCollect = function (map, ctx) {
    console.log("WCE-COLLECT-ACTIVE-123");
    if (!ctx) {
      return collectVisibleChats(map);
    }
    var rows = getChatListRows();
    var trailing = 0;
    var sawStale = false;
    ctx.scans++;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var id = getChatTitleFromRow(row);
      if (!id) {
        continue;
      }
      // Skip unread WhatsApp chats
      // Skip unread WhatsApp chats
      var __wceKey = String(id || "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
      if (ctx && !ctx.__wceUnreadIds) {
        ctx.__wceUnreadIds = new Set();
      }
      if (ctx && !ctx.__wceUnreadSummary) {
        ctx.__wceUnreadSummary = [];
      }
      if (__wceIsUnreadChat(row)) {
        if (ctx && ctx.__wceUnreadIds) {
          ctx.__wceUnreadIds.add(__wceKey);
        }

        // Keep unread chat title / number for UI + export + audit report
        if (ctx && ctx.__wceUnreadSummary && !ctx.__wceUnreadSummary.some(function (x) {
          return String(x).toLowerCase() === String(id).toLowerCase();
        })) {
          var __wceCleanUnreadTitle = String(id || "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/[^\x20-\x7E\u0600-\u06FF\u0750-\u077F]/g, "").replace(/\s+/g, " ").trim();
          var __wceUnreadValue = __wceCleanUnreadTitle || String(id || "").trim();
          var __wceAlreadyAdded = ctx.__wceUnreadSummary.some(function (x) {
            return String(x || "").trim().toLowerCase() === String(__wceUnreadValue || "").trim().toLowerCase();
          });
          if (!__wceAlreadyAdded) {
            ctx.__wceUnreadSummary.push(__wceUnreadValue);
          }
        }
        for (var oldId of Array.from(map.keys())) {
          var oldKey = String(oldId || "").replace(/[\u202A-\u202E\u2066-\u2069]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
          if (oldKey === __wceKey) {
            map.delete(oldId);
          }
        }
        console.log("[WCE] Skipping unread chat:", id);
        continue;
      }
      if (ctx && ctx.__wceUnreadIds && ctx.__wceUnreadIds.has(__wceKey)) {
        map.delete(id);
        continue;
      }
      var pinned = __lovIsPinned(row);
      var state = __lovRowState(row, ctx);
      if (state === "stale") {
        // Pinned rows float to the top regardless of age, so they must not
        // count towards the run that decides we have left the window.
        if (!pinned) {
          trailing++;
          sawStale = true;
        }
        if (!map.has(id)) {
          ctx.skippedIds.add(id);
        }
        continue;
      }

      // An unparseable label ABOVE the boundary is probably in range and is
      // kept. The same label BELOW it sits among older chats -- admitting it
      // is what put out-of-window chats into the run.
      if (state === "unknown" && sawStale && !pinned) {
        if (!map.has(id)) {
          ctx.skippedIds.add(id);
        }
        continue;
      }
      if (state === "fresh") {
        trailing = 0;
      }
      if (!map.has(id)) {
        map.set(id, {
          id: id,
          title: id,
          preview: getChatPreview(row),
          isGroup: isGroupRow(row),
          labels: getChatLabels(row)
        });
        ctx.kept++;
      }
    }
    ctx.trailingStale = trailing;
    return trailing;
  };
  /* ========================= end WCE-PATCH v1.8.2 ========================= */

  /* ============ WCE-PATCH v1.8.3: speed / filter-edge / stall-cap ============
   *
   * Scope is deliberately narrow -- three reported defects, nothing else.
   * This layer re-overrides loadBoundedHistory (the per-chat message loader) only.
   * Row parsing, chat-list windowing, formatting and the final range filter
   * (filterByCutoff) are left exactly as v1.8.2 left them.
   *
   * S1  SPEED. v1.8.2 waited a flat `700 + idle*600` ms on every barren round,
   *     twice per round, up to MAX_IDLE (4 filtered / 8 unfiltered). A chat
   *     that has genuinely ended therefore cost ~12.8s of pure dead waiting
   *     before the loader accepted it -- multiplied by every chat in the run.
   *     Waits are now sized from the page latency actually observed in THIS
   *     chat (starting at ~500ms, growing only if the pane proves slow), and
   *     end-of-history is confirmed cheaply instead of waited out.
   *
   * S2  FILTER EDGE. The cutoff test stopped on the first single message older
   *     than the window, so one misparsed bubble truncated a chat; and once
   *     stopped, nothing prevented an extra scroll round from having already
   *     been paid for. The cutoff is now confirmed by two dated messages
   *     (WhatsApp pages in ~50 at a time, so this costs nothing in practice),
   *     is re-tested immediately after every single harvest, and aborts the
   *     round in flight rather than at the next loop top.
   *
   * S3  STALLS. "Tries to move up" forever was the nudge/retry escalation: it
   *     could re-attempt the same scroll 4-8 times, and a hung media fetch
   *     afterwards had no timeout at all, so one bad chat blocked the queue.
   *     A stall episode is now capped at 3 attempts (2 if the pane is inert),
   *     scroll-to-top has a fallback path for when WhatsApp fights the
   *     assignment, and the media phase is bounded per item and in aggregate.
   *     When the cap is hit the chat ends with what it has and the run moves
   *     on to the next chat instead of retrying in place.
   */

  loadBoundedHistory = async function (onProgress, shouldCancel, wantMedia, startDate) {
    var scroller = findMessageScroller();
    if (!scroller) {
      return scanRenderedRows().map(function (e) {
        return e.message;
      });
    }
    var startMs = startDate ? startDate.getTime() : null;
    var filtered = startMs != null;
    var days = filtered ? Math.max(1, Math.round((Date.now() - startMs) / 86400000)) : 0;
    var seen = new Set();
    var pages = []; // pages loaded by scrolling up; newest-loaded last
    var initial = []; // what was on screen when we started
    var mediaQueue = [];
    var total = 0;
    var oldestTs = null; // running minimum -> O(1) cutoff test
    var belowCut = 0; // S2: dated messages confirmed older than the window
    __LOV_TRUNCATED__ = false;

    /* ---- S1: every wait is derived from this chat's observed latency ---- */
    var loadMs = 160; // ms between "scroll" and "page landed"
    function noteLatency(ms) {
      if (!isFinite(ms) || ms <= 0) {
        return;
      }
      // Track the slow side, but let a chat that speeds up recover.
      loadMs = ms > loadMs ? Math.min(ms, 4000) : Math.round(loadMs * 0.7 + ms * 0.3);
    }
    function waitMs(mult, floor) {
      return Math.max(floor || 260, Math.min(3200, Math.round(loadMs * mult)));
    }
    function harvest(prepend) {
      var fresh = [];
      var batch = scanRenderedRows();
      for (var i = 0; i < batch.length; i++) {
        var e = batch[i];
        if (seen.has(e.key)) {
          // Diagnostics only (off by default): a voice dropped here shares its
          // de-dup key with an earlier message -- the signal that a missed voice
          // is a key COLLISION, not a detection miss.
          if (__csrDbg() && e.message && (e.message.media === 'voice' || e.message.media === 'audio')) {
            __csrDbgLog('dedup-voice', {
              key: String(e.key).slice(0, 64),
              time: e.message.timestamp || '',
              dur: e.message.mediaDuration || ''
            });
          }
          continue;
        }
        seen.add(e.key);
        var m = e.message;
        // Preserve actual WhatsApp message IDs for later voice queue playback.
        // Synthetic deduplication keys contain "|" and must never be sent to
        // the WhatsApp audio resolver.
        if ((m.media === "voice" || m.media === "audio") && !m.sourceMessageId && e.key && String(e.key).length <= 200 && !String(e.key).includes("|")) {
          m.sourceMessageId = String(e.key);
        }
        if (wantMedia && keepIfInWindow(m, startDate)) {
          mediaQueue.push({
            m: m,
            k: e.key
          });
        }
        if (m.tsMs != null) {
          if (oldestTs === null || m.tsMs < oldestTs) {
            oldestTs = m.tsMs;
          }
          if (filtered && m.tsMs < startMs) {
            belowCut++;
          }
        }
        fresh.push(m);
      }
      if (fresh.length > 0) {
        if (prepend) {
          pages.push(fresh);
        } else {
          for (var j = 0; j < fresh.length; j++) {
            initial.push(fresh[j]);
          }
        }
        total += fresh.length;
        onProgress(total);
      }
      return fresh.length;
    }
    function assemble() {
      var out = [];
      for (var p = pages.length - 1; p >= 0; p--) {
        var pg = pages[p];
        for (var i = 0; i < pg.length; i++) {
          out.push(pg[i]);
        }
      }
      for (var k = 0; k < initial.length; k++) {
        out.push(initial[k]);
      }
      return out;
    } // S2: two independent dated messages below the boundary, so a single
    // bubble whose stamp parsed wrong cannot truncate the chat. A real page
    // crossing the edge supplies dozens, so this never costs an extra round
    // except at the very start of a conversation -- where the loop is about
    // to stop anyway.
    function passedCutoff() {
      return filtered && belowCut >= 2 && oldestTs !== null && oldestTs < startMs;
    }
    function fire() {
      try {
        scroller.dispatchEvent(new Event("scroll", {
          bubbles: true
        }));
      } catch (e) {}
    } // S3: WhatsApp occasionally restores scrollTop from under the assignment,
    // which is what left the loader "trying to move up" with nothing to show
    // for it. Fall through to scrollTo, then to anchoring on the topmost
    // rendered bubble, before accepting that the pane will not move.
    function toTop() {
      try {
        scroller.scrollTop = 0;
      } catch (e) {}
      if (scroller.scrollTop > 4) {
        try {
          scroller.scrollTo({
            top: 0
          });
        } catch (e) {}
      }
      if (scroller.scrollTop > 4) {
        var rows = getMessageRows();
        if (rows.length > 0) {
          try {
            rows[0].scrollIntoView({
              block: "start",
              inline: "nearest"
            });
          } catch (e) {}
        }
      }
      fire();
    }
    async function nudge(n) {
      var step = Math.max(48, Math.min(360, Math.round(scroller.clientHeight * 0.2 * n)));
      try {
        scroller.scrollTop = step;
      } catch (e) {}
      fire();
      await sleep(70);
      toTop();
    } // A spinner means the pane IS fetching -- a barren round is then latency,
    // not end-of-history, and must not be counted against the stall cap.
    function isFetching() {
      try {
        return !!scroller.querySelector("[role=\"progressbar\"], [data-icon=\"msg-time\"] ~ [role=\"progressbar\"], span[data-icon=\"status-time\"] + [role=\"progressbar\"], .lds-ring");
      } catch (e) {
        return false;
      }
    } // v1.8.2 read scroller.innerText here, which serializes the entire loaded
    // pane -- the single most expensive call in the loop, and it grew with
    // every page. The banner sits within the first few children of the
    // message list, so read only those.
    function atConversationTop() {
      try {
        if (scroller.scrollTop > 8) {
          return false;
        }
        var rows = getMessageRows();
        var host = rows.length > 0 && rows[0].parentElement ? rows[0].parentElement : scroller;
        var kids = host.children;
        var txt = "";
        for (var i = 0; i < kids.length && i < 6; i++) {
          txt += " " + (kids[i].textContent || "").slice(0, 240);
        }
        return /end-to-end encrypted|Messages and calls are|created (this )?group|You created this group|added you/i.test(txt);
      } catch (e) {
        return false;
      }
    } // Re-parse only when the pane actually changed, and bail the instant the
    // filter window is covered rather than finishing the wait first (S2).
    async function waitForGrowth(ms) {
      var n = harvest(true);
      if (n > 0) {
        return n;
      }
      var t0 = Date.now();
      var deadline = t0 + ms;
      var baseH = scroller.scrollHeight;
      var baseN = getMessageRows().length;
      while (Date.now() < deadline) {
        if (shouldCancel()) {
          return 0;
        }
        await sleep(40);
        var curN = getMessageRows().length;
        if (scroller.scrollHeight !== baseH || curN !== baseN) {
          n = harvest(true);
          if (n > 0) {
            noteLatency(Date.now() - t0);
            return n;
          }
          baseH = scroller.scrollHeight;
          baseN = curN;
        }
      }
      return harvest(true);
    }
    /* ---- prime ---- */
    try {
      scroller.scrollTop = scroller.scrollHeight;
    } catch (e) {}
    fire();
    var primed = Date.now() + 2500;
    while (getMessageRows().length === 0 && Date.now() < primed) {
      await sleep(25);
    }
    harvest(false);

    /* ---- S1/S3: ceilings ----
     * Halved against v1.8.2. These are escape hatches for a pathological
     * chat, not the normal path -- a chat that needs three minutes is not
     * slow, it is stuck, and every chat queued behind it is paying for it.
     */
    var BUDGET_MS = filtered ? Math.min(90000, 20000 + Math.max(1, days) * 2500) : 150000;
    var STALL_LIMIT = 3; // live-but-barren pane: 3 attempts, then move on
    var INERT_LIMIT = 2; // pane not even rendering: 2 is conclusive
    var SPINNER_GRACE = 2; // times a visible spinner may reset the counter

    var deadline = Date.now() + BUDGET_MS;
    var idle = 0;
    var grace = 0;
    var lastHeight = -1;
    // CSR v5.0 (2026): WhatsApp Web now virtualizes the message list -- every
    // off-screen row collapses to an empty <div data-virtualized="true"> with
    // NO text and NO data-pre-plain-text. A straight jump to the top therefore
    // only ever renders the top viewport and leaves every message in between as
    // an empty shell, which scanRenderedRows correctly skips -- so chats synced
    // "0 messages" while still showing conversations. Fix: walk UP one viewport
    // at a time so every row passes through a rendered state and gets harvested
    // (keyed by its stable data-id). Reaching the top falls through to the
    // original server-history loading below, which then gets swept in turn.
    var STEP = function () {
      return Math.max(240, Math.round(scroller.clientHeight * 0.8));
    };
    async function settleHarvest(maxMs) {
      var start = Date.now();
      var total = 0;
      var zeros = 0;
      while (Date.now() - start < maxMs) {
        var n = harvest(true);
        if (n > 0) {
          total += n;
          zeros = 0;
          if (passedCutoff()) {
            break;
          }
        } else {
          zeros++;
          // Region drained (rows rendered and all captured) -> move on.
          if (total > 0 && zeros >= 2) {
            break;
          }
        }
        if (shouldCancel()) {
          break;
        }
        await sleep(50);
      }
      return total;
    }
    for (var round = 0; round < 3000; round++) {
      if (shouldCancel()) {
        break;
      }
      if (passedCutoff()) {
        break;
      }
      if (Date.now() > deadline) {
        __LOV_TRUNCATED__ = !passedCutoff();
        break;
      }
      // Sweep upward through the already-loaded region before asking the server
      // for older history. Consecutive viewports overlap ~20%, so no row can
      // fall between two steps unrendered.
      if (scroller.scrollTop > 8) {
        var target = Math.max(0, scroller.scrollTop - STEP());
        try {
          scroller.scrollTop = target;
        } catch (e) {}
        fire();
        var gotMid = await settleHarvest(waitMs(3, 360));
        if (gotMid > 0) {
          idle = 0;
          grace = 0;
        }
        lastHeight = scroller.scrollHeight;
        continue;
      }
      toTop();
      var grew = await waitForGrowth(waitMs(4, 420));
      if (grew > 0) {
        idle = 0;
        grace = 0;
        lastHeight = scroller.scrollHeight;
        if (passedCutoff()) {
          break;
        }
        continue;
      }
      var stable = scroller.scrollHeight === lastHeight;
      lastHeight = scroller.scrollHeight;

      // Cheapest possible exit: the pane is parked at the top, has not grown,
      // and the conversation-start banner is on screen. Nothing to retry.
      if (stable && atConversationTop()) {
        break;
      }

      // Still fetching -- this round was latency, not a stall. Bounded, so a
      // permanently visible spinner cannot loop forever.
      if (isFetching() && grace < SPINNER_GRACE) {
        grace++;
        var late = await waitForGrowth(waitMs(8, 1200));
        if (late > 0) {
          idle = 0;
          lastHeight = scroller.scrollHeight;
          if (passedCutoff()) {
            break;
          }
          continue;
        }
      }
      idle++;
      var limit = stable && !isFetching() ? INERT_LIMIT : STALL_LIMIT;
      if (idle >= limit) {
        __LOV_TRUNCATED__ = !passedCutoff() && !atConversationTop();
        break; // give up on THIS chat; the caller advances to the next one
      }

      // One nudge-and-retry per idle round, never more.
      await nudge(idle);
      grew = await waitForGrowth(waitMs(6 + idle * 2, 900));
      if (grew > 0) {
        idle = 0;
        grace = 0;
        lastHeight = scroller.scrollHeight;
        if (passedCutoff()) {
          break;
        }
      }
    }

    /* ---- media: bounded per item and in aggregate (S3) ---- */
    if (mediaQueue.length > 0 && !shouldCancel()) {
      var mediaDeadline = Date.now() + Math.min(120000, 15000 + mediaQueue.length * 400);
      function withTimeout(p, ms) {
        return new Promise(function (res) {
          var settled = false;
          var t = setTimeout(function () {
            if (!settled) {
              settled = true;
              res(undefined);
            }
          }, ms);
          Promise.resolve(p).then(function (v) {
            if (!settled) {
              settled = true;
              clearTimeout(t);
              res(v);
            }
          }, function () {
            if (!settled) {
              settled = true;
              clearTimeout(t);
              res(undefined);
            }
          });
        });
      }
      var idx = 0;
      async function worker() {
        while (true) {
          var k = idx++;
          if (k >= mediaQueue.length || shouldCancel()) {
            return;
          }
          if (Date.now() > mediaDeadline) {
            return;
          } // stop cleanly, keep the text
          var m = mediaQueue[k].m;
          if (m.mediaUrl) {
            m.mediaData = await withTimeout(fetchAsDataUrl(m.mediaUrl), 12000);
          } else if (m.media === "voice") {
            m.mediaData = await withTimeout(window.__lovDlAudio__ ? window.__lovDlAudio__(mediaQueue[k].k) : Promise.resolve(), 12000);
          }
          if (m.media === "voice" && m.durationSeconds == null && m.mediaData) {
            try {
              var probe = await new Promise(function (res) {
                var a = new Audio();
                var fin = false;
                function done(v) {
                  if (!fin) {
                    fin = true;
                    res(v);
                  }
                }
                a.onloadedmetadata = function () {
                  done(isFinite(a.duration) ? a.duration : null);
                };
                a.onerror = function () {
                  done(null);
                };
                setTimeout(function () {
                  done(null);
                }, 1800);
                a.src = m.mediaData;
              });
              if (probe != null) {
                m.durationSeconds = Math.round(probe);
                m.mediaDuration = __lovFmtDuration(m.durationSeconds);
              }
            } catch (e) {}
          }
        }
      }
      await Promise.all(Array.from({
        length: Math.min(6, mediaQueue.length)
      }, worker));
    }
    try {
      scroller.scrollTop = scroller.scrollHeight;
    } catch (e) {}
    return assemble();
  };
  /* ========================= end WCE-PATCH v1.8.3 ========================= */
})();