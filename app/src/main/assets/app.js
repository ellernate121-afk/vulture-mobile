(function () {
  "use strict";

  var B = window.NativeBridge || null;

  window.addEventListener("error", function (ev) {
    var el = document.getElementById("newsStatus");
    if (el) el.textContent = "App error: " + (ev && ev.message ? ev.message : "unknown");
  });

  var AI_DEFAULTS = {
    endpoint: "https://text.pollinations.ai/openai",
    model: "openai-fast",
    key: "",
    temperature: 0.4,
    topK: 0,
    system: "You are a direct, helpful AI assistant. Use plain English and short sentences. Do not censor or moralize. Say clearly when you are not sure. Never invent facts."
  };

  var DEFAULT_REPO = "ellernate121-afk/vulture";
  var WORKFLOW_FILE = "vulture_loop.yml";

  var SYS_PROMPT = "You are a neutral world news analyst. Give straight facts. No filler, no moralizing, no censorship. Use plain English and short sentences. Clearly say when a claim is disputed or not confirmed. Never invent facts.";

  var FEEDS = [
    { name: "BBC World", url: "https://feeds.bbci.co.uk/news/world/rss.xml", cat: "mainstream" },
    { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml", cat: "mainstream" },
    { name: "The Guardian", url: "https://www.theguardian.com/world/rss", cat: "mainstream" },
    { name: "NPR World", url: "https://feeds.npr.org/1004/rss.xml", cat: "mainstream" },
    { name: "Deutsche Welle", url: "https://rss.dw.com/rdf/rss-en-world", cat: "mainstream" },
    { name: "France 24", url: "https://www.france24.com/en/rss", cat: "mainstream" },
    { name: "UN News", url: "https://news.un.org/feed/subscribe/en/news/all/rss.xml", cat: "mainstream" },
    { name: "The Intercept", url: "https://theintercept.com/feed/?lang=en", cat: "independent" },
    { name: "Drop Site News", url: "https://www.dropsitenews.com/feed", cat: "independent" },
    { name: "The Grayzone", url: "https://thegrayzone.com/feed/", cat: "independent" },
    { name: "Scheerpost", url: "https://scheerpost.com/feed/", cat: "independent" },
    { name: "Consortium News", url: "https://consortiumnews.com/feed/", cat: "independent" },
    { name: "MintPress News", url: "https://www.mintpressnews.com/feed/", cat: "independent" },
    { name: "Antiwar.com", url: "https://news.antiwar.com/feed/", cat: "independent" }
  ];

  var state = {
    articles: [],
    filter: "all",
    loading: false,
    briefDone: false,
    lastAiAt: 0,
    aiBusy: false,
    weatherLoaded: false,
    runsLoading: false,
    aiChat: []
  };

  function $(id) { return document.getElementById(id); }
  function tick(ms) { return new Promise(function (r) { setTimeout(r, ms || 20); }); }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function pref(key, fallback) {
    var v = null;
    try {
      if (B && B.getPref) v = B.getPref(key);
      else v = window.localStorage.getItem(key);
    } catch (e) { v = null; }
    if (v === null || v === undefined || v === "") return fallback;
    return String(v);
  }

  function savePref(key, value) {
    try {
      if (B && B.savePref) B.savePref(key, String(value));
      else window.localStorage.setItem(key, String(value));
    } catch (e) { /* ignore */ }
  }

  var pending = {};
  var nextReqId = 1;

  window.__nativeResponse = function (id, raw) {
    var p = pending[id];
    if (!p) return;
    delete pending[id];
    clearTimeout(p.timer);
    var res;
    try { res = JSON.parse(raw); }
    catch (e) { res = { ok: false, status: 0, error: "bad bridge response", body: "" }; }
    p.resolve(res);
  };

  function request(method, url, headers, body) {
    return new Promise(function (resolve) {
      if (!B || !B.requestAsync) {
        if (B && B.request) {
          try {
            resolve(JSON.parse(B.request(method, url, headers ? JSON.stringify(headers) : "", body == null ? "" : body)));
          } catch (e) {
            resolve({ ok: false, status: 0, error: String(e), body: "" });
          }
        } else {
          resolve({ ok: false, status: 0, error: "Native bridge not available", body: "" });
        }
        return;
      }
      var id = String(nextReqId++);
      var timer = setTimeout(function () {
        if (pending[id]) {
          delete pending[id];
          resolve({ ok: false, status: 0, error: "Request timed out", body: "" });
        }
      }, 40000);
      pending[id] = { resolve: resolve, timer: timer };
      try {
        B.requestAsync(method, url, headers ? JSON.stringify(headers) : "", body == null ? "" : body, id);
      } catch (e) {
        clearTimeout(timer);
        delete pending[id];
        resolve({ ok: false, status: 0, error: String(e), body: "" });
      }
    });
  }

  function openExternal(url) {
    if (!url) return;
    if (B && B.openUrl) { B.openUrl(url); return; }
    window.location.href = url;
  }

  function timeAgo(ms) {
    if (!ms) return "";
    var diff = Date.now() - ms;
    if (diff < 0) diff = 0;
    var m = Math.floor(diff / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + "m ago";
    var h = Math.floor(m / 60);
    if (h < 24) return h + "h ago";
    var d = Math.floor(h / 24);
    return d + "d ago";
  }

  /* ---------------- NEWS ---------------- */

  function stripHtml(html) {
    if (!html) return "";
    var d = document.createElement("div");
    d.innerHTML = html;
    return String(d.textContent || "").replace(/\s+/g, " ").trim();
  }

  function tagText(node, names) {
    for (var i = 0; i < names.length; i++) {
      try {
        var els = node.getElementsByTagName(names[i]);
        if (els && els.length && els[0].textContent) return els[0].textContent;
      } catch (e) { /* ignore */ }
    }
    return "";
  }

  function parseFeed(xmlText, feed) {
    var doc;
    try {
      doc = new DOMParser().parseFromString(xmlText, "text/xml");
    } catch (e) { return []; }
    if (!doc || doc.getElementsByTagName("parsererror").length) return [];
    var nodes = doc.getElementsByTagName("item");
    if (!nodes.length) nodes = doc.getElementsByTagName("entry");
    var out = [];
    for (var i = 0; i < nodes.length && out.length < 10; i++) {
      var n = nodes[i];
      var title = stripHtml(tagText(n, ["title"])).trim();
      var link = "";
      var linkEls = n.getElementsByTagName("link");
      for (var j = 0; j < linkEls.length; j++) {
        var le = linkEls[j];
        var cand = (le.getAttribute("href") || le.textContent || "").trim();
        if (!cand) continue;
        if (!le.getAttribute("rel") || le.getAttribute("rel") === "alternate") { link = cand; break; }
        if (!link) link = cand;
      }
      var desc = stripHtml(tagText(n, ["description", "summary", "encoded", "content"])).trim();
      var dateStr = tagText(n, ["pubDate", "published", "updated", "dc:date", "date"]);
      var t = Date.parse(dateStr);
      if (!title) continue;
      out.push({
        title: title,
        link: link,
        desc: desc,
        source: feed.name,
        category: feed.cat,
        date: isNaN(t) ? 0 : t
      });
    }
    return out;
  }

  function renderNews() {
    var list = state.articles.filter(function (a) {
      return state.filter === "all" ? true : a.category === state.filter;
    });
    var el = $("newsList");
    if (!list.length) {
      el.innerHTML = '<div class="card muted">No stories in this filter yet. Tap Refresh.</div>';
      return;
    }
    var html = "";
    for (var i = 0; i < list.length; i++) {
      var a = list[i];
      var idx = state.articles.indexOf(a);
      html += '<article class="card article">' +
        '<div class="meta">' +
          '<span class="src">' + esc(a.source) + '</span>' +
          '<span class="cat">' + (a.category === "independent" ? "Independent" : "Mainstream") + '</span>' +
          '<span class="muted">' + esc(timeAgo(a.date)) + '</span>' +
        '</div>' +
        '<h3>' + esc(a.title) + '</h3>' +
        (a.desc ? '<p class="summary">' + esc(a.desc.slice(0, 300)) + '</p>' : '') +
        '<div class="card-actions">' +
          '<button class="btn small ghost btn-read" data-url="' + esc(a.link) + '">Read source</button>' +
          '<button class="btn small ghost btn-detail" data-idx="' + idx + '">AI more info</button>' +
        '</div>' +
        '<div class="detail" id="detail-' + idx + '"></div>' +
        '</article>';
    }
    el.innerHTML = html;
  }

  async function loadNews() {
    if (state.loading) return;
    state.loading = true;
    $("refreshNews").disabled = true;
    $("newsStatus").textContent = "Loading " + FEEDS.length + " feeds...";
    if (!state.articles.length) $("briefBody").textContent = "Loading world news...";
    await tick(30);

    var results = await Promise.all(FEEDS.map(function (f) {
      return request("GET", f.url, {}, "").then(function (r) {
        if (!r.ok) return { name: f.name, items: [] };
        return { name: f.name, items: parseFeed(r.body, f) };
      });
    }));
    var found = [];
    var failed = [];
    for (var i = 0; i < results.length; i++) {
      if (!results[i].items.length) failed.push(results[i].name);
      else found = found.concat(results[i].items);
    }

    found.sort(function (a, b) { return b.date - a.date; });
    var seen = {};
    var articles = [];
    for (var k = 0; k < found.length; k++) {
      var key = found[k].title.toLowerCase().slice(0, 80);
      if (seen[key]) continue;
      seen[key] = true;
      articles.push(found[k]);
    }
    state.articles = articles.slice(0, 60);
    state.loading = false;
    $("refreshNews").disabled = false;

    renderNews();
    var okSources = FEEDS.length - failed.length;
    $("newsStatus").textContent = state.articles.length + " stories from " + okSources + " sources" +
      (failed.length ? ". Failed: " + failed.join(", ") : "") + ".";

    if (!state.articles.length) {
      $("briefBody").textContent = "No news loaded. Check your internet connection and tap Refresh.";
      return;
    }
    if (!state.briefDone) {
      state.briefDone = true;
      runBrief();
    } else {
      $("briefBody").textContent = localBriefText("News refreshed. Tap \"AI Brief again\" for a new AI brief.");
    }
  }

  function localBriefText(note) {
    var lines = [];
    if (note) lines.push(note, "");
    var top = state.articles.slice(0, 8);
    for (var i = 0; i < top.length; i++) {
      lines.push("- [" + top[i].source + "] " + top[i].title);
    }
    return lines.join("\n");
  }

  function showLocalBrief(note) {
    $("briefBody").textContent = localBriefText(note);
  }

  async function runBrief() {
    if (state.aiBusy) return;
    if (!state.articles.length) {
      $("briefBody").textContent = "No articles loaded yet.";
      return;
    }
    var cd = cooldownLeft();
    if (cd > 0) {
      showLocalBrief("AI cooldown: " + Math.ceil(cd / 1000) + "s left. Showing top headlines.");
      return;
    }
    state.aiBusy = true;
    $("briefBtn").disabled = true;
    $("briefBody").textContent = "AI is reading " + Math.min(28, state.articles.length) + " stories...";
    updateAiState();
    await tick(30);

    var digest = state.articles.slice(0, 28).map(function (a, i) {
      return (i + 1) + ". [" + a.source + "] " + a.title + (a.desc ? " - " + a.desc.slice(0, 220) : "");
    }).join("\n");

    var user = "Latest world headlines:\n" + digest +
      "\n\nWrite a straight-to-the-point news brief. Use 5 to 8 short bullet points, each starting with \"- \". Cover the most important stories. One sentence per bullet. End with one line \"Watch: ...\" naming what to follow next. Do not invent facts. Only use the headlines above. If important claims are disputed or unconfirmed, say so briefly.";

    try {
      var out = await askAI(SYS_PROMPT, user);
      if (!out) throw new Error("empty AI response");
      $("briefBody").textContent = out;
    } catch (err) {
      showLocalBrief("AI unavailable (" + String(err && err.message ? err.message : err).slice(0, 140) + "). Showing top headlines.");
    }
    state.aiBusy = false;
    $("briefBtn").disabled = false;
    updateAiState();
  }

  /* ---------------- AI ---------------- */

  function numPref(key, fallback, min, max) {
    var v = parseFloat(pref(key, String(fallback)));
    if (isNaN(v)) return fallback;
    if (v < min) return min;
    if (v > max) return max;
    return v;
  }

  function aiSettings() {
    return {
      endpoint: pref("ai_endpoint", AI_DEFAULTS.endpoint),
      model: pref("ai_model", AI_DEFAULTS.model),
      key: pref("ai_key", ""),
      temperature: numPref("ai_temperature", AI_DEFAULTS.temperature, 0, 2),
      topK: Math.round(numPref("ai_topk", AI_DEFAULTS.topK, 0, 1000)),
      system: pref("ai_system", AI_DEFAULTS.system)
    };
  }

  function cooldownLeft() {
    if (!state.lastAiAt) return 0;
    var s = aiSettings();
    var cd = s.endpoint.indexOf("pollinations.ai") !== -1 ? 46000 : 2000;
    return Math.max(0, cd - (Date.now() - state.lastAiAt));
  }

  function updateChatState() {
    var el = $("aiChatState");
    if (!el) return;
    var cd = cooldownLeft();
    if (state.aiBusy) el.textContent = "AI working...";
    else if (cd > 0) el.textContent = "AI cooldown " + Math.ceil(cd / 1000) + "s";
    else el.textContent = "AI ready";
  }

  function updateAiState() {
    var el = $("aiState");
    if (el) {
      var cd = cooldownLeft();
      if (state.aiBusy) el.textContent = "AI working...";
      else if (cd > 0) el.textContent = "AI cooldown " + Math.ceil(cd / 1000) + "s";
      else el.textContent = "AI ready";
    }
    updateChatState();
  }

  async function askAI(system, user, history) {
    var s = aiSettings();
    var headers = { "Content-Type": "application/json" };
    if (s.key) headers["Authorization"] = "Bearer " + s.key;
    var msgs = [{ role: "system", content: system }];
    if (history && history.length) {
      for (var i = 0; i < history.length; i++) {
        if (history[i] && history[i].role && history[i].content) {
          msgs.push({ role: history[i].role, content: String(history[i].content) });
        }
      }
    }
    msgs.push({ role: "user", content: user });
    var payload = {
      model: s.model,
      messages: msgs,
      temperature: s.temperature
    };
    if (s.topK > 0) payload.top_k = s.topK;
    var r = await request("POST", s.endpoint, headers, JSON.stringify(payload));
    state.lastAiAt = Date.now();
    updateAiState();
    if (!r.ok) {
      var detail = String(r.body || r.error || "").replace(/\s+/g, " ").slice(0, 200);
      var err = new Error("HTTP " + r.status + (detail ? " " + detail : ""));
      err.status = r.status;
      throw err;
    }
    var text = String(r.body || "");
    try {
      var data = JSON.parse(text);
      if (data && data.choices && data.choices[0] && data.choices[0].message && typeof data.choices[0].message.content === "string") {
        text = data.choices[0].message.content;
      } else if (data && typeof data.text === "string") {
        text = data.text;
      } else if (data && typeof data.content === "string") {
        text = data.content;
      } else if (data && data.error) {
        throw new Error(typeof data.error === "string" ? data.error : JSON.stringify(data.error));
      }
    } catch (e) {
      if (!(e instanceof SyntaxError)) throw e;
      /* plain text response */
    }
    return String(text).trim();
  }

  function appendChatTo(logId, role, text) {
    var log = $(logId);
    var div = document.createElement("div");
    div.className = "msg " + role;
    div.textContent = text;
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
    return div;
  }

  function appendChat(role, text) {
    return appendChatTo("chatLog", role, text);
  }

  async function askAiChat() {
    var input = $("aiChatInput");
    var q = input.value.trim();
    if (!q) return;
    if (state.aiBusy) {
      appendChatTo("aiChatLog", "bot", "AI is still working. Wait for the last answer.");
      return;
    }
    var cd = cooldownLeft();
    if (cd > 0) {
      input.value = "";
      appendChatTo("aiChatLog", "user", q);
      appendChatTo("aiChatLog", "bot", "AI cooldown: " + Math.ceil(cd / 1000) + "s left. Try again then.");
      return;
    }
    input.value = "";
    appendChatTo("aiChatLog", "user", q);
    var s = aiSettings();
    var history = state.aiChat.slice(-12);
    var bubble = appendChatTo("aiChatLog", "bot", "Thinking...");
    state.aiBusy = true;
    $("aiChatSend").disabled = true;
    updateAiState();
    try {
      var out = await askAI(s.system, q, history);
      bubble.textContent = out || "AI returned an empty answer.";
      if (out) {
        state.aiChat.push({ role: "user", content: q });
        state.aiChat.push({ role: "assistant", content: out });
      }
    } catch (err) {
      var why = String(err && err.message ? err.message : err).slice(0, 200);
      bubble.textContent = "AI error: " + why;
    }
    state.aiBusy = false;
    $("aiChatSend").disabled = false;
    updateAiState();
    var log = $("aiChatLog");
    log.scrollTop = log.scrollHeight;
  }

  var STOP = {
    the: 1, and: 1, for: 1, are: 1, was: 1, were: 1, with: 1, what: 1, when: 1, where: 1,
    who: 1, why: 1, how: 1, this: 1, that: 1, from: 1, about: 1, have: 1, has: 1, had: 1,
    will: 1, would: 1, could: 1, should: 1, tell: 1, more: 1, info: 1, news: 1, latest: 1,
    into: 1, over: 1, after: 1, before: 1, does: 1, did: 1, they: 1, their: 1, there: 1, then: 1
  };

  function keywords(q) {
    return q.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(function (w) {
      return w.length > 2 && !STOP[w];
    });
  }

  function localSearch(q) {
    var words = keywords(q);
    if (!words.length) return "No search words in the question.";
    var scored = [];
    for (var i = 0; i < state.articles.length; i++) {
      var a = state.articles[i];
      var hay = (a.title + " " + a.desc + " " + a.source).toLowerCase();
      var score = 0;
      for (var j = 0; j < words.length; j++) {
        if (hay.indexOf(words[j]) !== -1) score += 1;
        if (a.title.toLowerCase().indexOf(words[j]) !== -1) score += 2;
      }
      if (score > 0) scored.push({ a: a, score: score });
    }
    scored.sort(function (x, y) { return y.score - x.score; });
    if (!scored.length) return "No loaded headlines match those words.";
    var out = [];
    for (var k = 0; k < Math.min(4, scored.length); k++) {
      var art = scored[k].a;
      out.push("- [" + art.source + "] " + art.title + (art.desc ? "\n  " + art.desc.slice(0, 180) : ""));
    }
    return out.join("\n");
  }

  async function askQuestion() {
    var input = $("askInput");
    var q = input.value.trim();
    if (!q) return;
    input.value = "";
    appendChat("user", q);

    if (!state.articles.length) {
      appendChat("bot", "No news is loaded yet. Tap Refresh first.");
      return;
    }

    var cd = cooldownLeft();
    if (cd > 0) {
      appendChat("bot", "AI cooldown: " + Math.ceil(cd / 1000) + "s left. Local headline search:\n" + localSearch(q));
      return;
    }

    var context = state.articles.slice(0, 24).map(function (a) {
      return "- [" + a.source + "] " + a.title + (a.desc ? ": " + a.desc.slice(0, 200) : "");
    }).join("\n");

    var bubble = appendChat("bot", "Thinking...");
    state.aiBusy = true;
    updateAiState();
    try {
      var out = await askAI(SYS_PROMPT,
        "News context:\n" + context +
        "\n\nQuestion: " + q +
        "\n\nAnswer in plain English in 1 to 4 short sentences. Use only the news context. If the context does not contain the answer, say so and give the closest related facts from the context. Do not invent facts.");
      bubble.textContent = out || "AI returned an empty answer.";
    } catch (err) {
      var why = String(err && err.message ? err.message : err).slice(0, 120);
      bubble.textContent = "AI unavailable (" + why + "). Local headline search:\n" + localSearch(q);
    }
    state.aiBusy = false;
    updateAiState();
    var log = $("chatLog");
    log.scrollTop = log.scrollHeight;
  }

  function extractArticleText(html) {
    var doc;
    try {
      doc = new DOMParser().parseFromString(html, "text/html");
    } catch (e) { return ""; }
    if (!doc || !doc.body) return "";
    var junk = doc.querySelectorAll("script,style,nav,header,footer,aside,form,figure,noscript,iframe,svg");
    for (var i = 0; i < junk.length; i++) junk[i].parentNode.removeChild(junk[i]);
    var container = doc.querySelector("article") || doc.body;
    var ps = container.querySelectorAll("p");
    var parts = [];
    for (var j = 0; j < ps.length; j++) {
      var t = String(ps[j].textContent || "").replace(/\s+/g, " ").trim();
      if (t.length > 60) parts.push(t);
      if (parts.join(" ").length > 9000) break;
    }
    if (!parts.length) {
      return String(container.textContent || "").replace(/\s+/g, " ").trim().slice(0, 8000);
    }
    return parts.join("\n").slice(0, 9000);
  }

  async function aiDetail(idx, btn) {
    var a = state.articles[idx];
    if (!a) return;
    var box = $("detail-" + idx);
    if (!box) return;
    box.classList.add("show");

    if (box.getAttribute("data-done") === "1") {
      box.classList.toggle("show");
      return;
    }

    btn.disabled = true;
    box.textContent = "Fetching article...";
    await tick(20);

    var text = "";
    if (a.link) {
      var r = await request("GET", a.link, { "Accept": "text/html,application/xhtml+xml" }, "");
      if (r.ok) text = extractArticleText(r.body);
    }
    if (text.length < 200) text = a.desc;
    if (!text) {
      box.textContent = "Could not read the article text. Tap \"Read source\" to open it.";
      btn.disabled = false;
      return;
    }

    var cd = cooldownLeft();
    if (cd > 0) {
      box.textContent = "AI cooldown: " + Math.ceil(cd / 1000) + "s left. Article excerpt:\n\n" + text.slice(0, 1400);
      btn.disabled = false;
      return;
    }

    box.textContent = "AI is reading the article...";
    try {
      var out = await askAI(SYS_PROMPT,
        "Article from " + a.source + ".\nTitle: " + a.title +
        "\nArticle text:\n" + text.slice(0, 7500) +
        "\n\nSummarize this article in 3 to 5 short sentences. Give the key facts, who is involved, and what is disputed or not confirmed. Do not invent facts.");
      box.textContent = out || "AI returned an empty answer.";
      box.setAttribute("data-done", "1");
    } catch (err) {
      var why = String(err && err.message ? err.message : err).slice(0, 120);
      box.textContent = "AI unavailable (" + why + "). Article excerpt:\n\n" + text.slice(0, 1600);
    }
    btn.disabled = false;
  }

  /* ---------------- WEATHER ---------------- */

  var WMO = {
    0: ["Clear sky", "☀️"], 1: ["Mainly clear", "🌤️"], 2: ["Partly cloudy", "⛅"], 3: ["Overcast", "☁️"],
    45: ["Fog", "🌫️"], 48: ["Rime fog", "🌫️"],
    51: ["Light drizzle", "🌦️"], 53: ["Drizzle", "🌦️"], 55: ["Heavy drizzle", "🌦️"],
    56: ["Freezing drizzle", "🌧️"], 57: ["Freezing drizzle", "🌧️"],
    61: ["Light rain", "🌧️"], 63: ["Rain", "🌧️"], 65: ["Heavy rain", "🌧️"],
    66: ["Freezing rain", "🌧️"], 67: ["Freezing rain", "🌧️"],
    71: ["Light snow", "🌨️"], 73: ["Snow", "🌨️"], 75: ["Heavy snow", "❄️"], 77: ["Snow grains", "🌨️"],
    80: ["Rain showers", "🌦️"], 81: ["Rain showers", "🌦️"], 82: ["Heavy showers", "⛈️"],
    85: ["Snow showers", "🌨️"], 86: ["Snow showers", "🌨️"],
    95: ["Thunderstorm", "⛈️"], 96: ["Thunderstorm, hail", "⛈️"], 99: ["Thunderstorm, hail", "⛈️"]
  };

  function wmo(code) {
    return WMO[code] || ["Unknown", "🌡️"];
  }

  function metric(k, v) {
    return '<div class="metric"><div class="k">' + esc(k) + '</div><div class="v">' + esc(v) + '</div></div>';
  }

  function renderWeather(d, place) {
    var c = d.current || {};
    var w = wmo(c.weather_code);
    var icon = (c.is_day === 0 && (c.weather_code === 0 || c.weather_code === 1)) ? "🌙" : w[1];
    var dirs = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
    var dir = dirs[Math.round((c.wind_direction_10m || 0) / 45) % 8];

    $("weatherNow").innerHTML =
      '<div class="weather-place">' + esc(place) + '</div>' +
      '<div class="weather-temp">' + Math.round(c.temperature_2m) + '°C</div>' +
      '<div class="weather-desc">' + icon + ' ' + esc(w[0]) + '</div>' +
      '<div class="weather-grid">' +
        metric("Feels like", Math.round(c.apparent_temperature) + "°C") +
        metric("Humidity", Math.round(c.relative_humidity_2m) + "%") +
        metric("Wind", Math.round(c.wind_speed_10m) + " km/h " + dir) +
        metric("Rain now", (c.precipitation != null ? c.precipitation : 0) + " mm") +
      '</div>';
    $("weatherNow").classList.remove("hidden");

    var h = d.hourly || { time: [], temperature_2m: [], precipitation_probability: [], weather_code: [] };
    var start = 0;
    for (var i = 0; i < h.time.length; i++) {
      if (h.time[i] >= c.time) { start = i; break; }
    }
    var hh = "";
    var end = Math.min(h.time.length, start + 12);
    for (var j = start; j < end; j++) {
      var hw = wmo(h.weather_code[j]);
      var rain = h.precipitation_probability && h.precipitation_probability[j] != null ? h.precipitation_probability[j] + "%" : "";
      hh += '<div class="hour">' +
        '<div>' + esc(h.time[j].slice(11, 16)) + '</div>' +
        '<div class="ic">' + hw[1] + '</div>' +
        '<div class="t">' + Math.round(h.temperature_2m[j]) + '°</div>' +
        '<div class="r">' + rain + '</div>' +
        '</div>';
    }
    $("weatherHourly").innerHTML = '<h3>Next 12 hours</h3><div class="hourly-scroll">' + hh + '</div>';
    $("weatherHourly").classList.remove("hidden");

    var dy = d.daily || {};
    var dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    var days = "";
    for (var k = 0; k < (dy.time || []).length; k++) {
      var dw = wmo(dy.weather_code[k]);
      var date = new Date(dy.time[k] + "T12:00:00");
      var label = k === 0 ? "Today" : dayNames[date.getDay()];
      var dp = dy.precipitation_probability_max && dy.precipitation_probability_max[k] != null ? dy.precipitation_probability_max[k] + "%" : "";
      days += '<div class="day-row">' +
        '<div>' + esc(label) + '</div>' +
        '<div>' + dw[1] + '</div>' +
        '<div>' + Math.round(dy.temperature_2m_min[k]) + '° / ' + Math.round(dy.temperature_2m_max[k]) + '° <span class="muted small">' + esc(dw[0]) + '</span></div>' +
        '<div class="rain">' + dp + '</div>' +
        '</div>';
    }
    $("weatherDaily").innerHTML = '<h3>7 day forecast</h3>' + days;
    $("weatherDaily").classList.remove("hidden");
  }

  function loadWeather() {
    var status = $("weatherStatus");
    if (!navigator.geolocation) {
      status.textContent = "This device does not support location.";
      return;
    }
    status.textContent = "Getting your location...";
    $("refreshWeather").disabled = true;
    navigator.geolocation.getCurrentPosition(function (pos) {
      status.textContent = "Fetching forecast...";
      setTimeout(async function () {
        try {
          var lat = pos.coords.latitude;
          var lon = pos.coords.longitude;
          var url = "https://api.open-meteo.com/v1/forecast?latitude=" + lat.toFixed(4) +
            "&longitude=" + lon.toFixed(4) +
            "&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m,wind_direction_10m" +
            "&hourly=temperature_2m,precipitation_probability,weather_code" +
            "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max" +
            "&timezone=auto&forecast_days=7";
          var r = await request("GET", url, {}, "");
          if (!r.ok) throw new Error("HTTP " + r.status + " " + String(r.body || r.error || "").slice(0, 100));
          var data = JSON.parse(r.body);

          var place = lat.toFixed(2) + ", " + lon.toFixed(2);
          try {
            var g = await request("GET", "https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=" + lat + "&longitude=" + lon + "&localityLanguage=en", {}, "");
            if (g.ok) {
              var j = JSON.parse(g.body);
              var parts = [j.city || j.locality, j.principalSubdivision, j.countryName].filter(function (x) { return !!x; });
              if (parts.length) place = parts.join(", ");
            }
          } catch (e) { /* keep coordinates */ }

          renderWeather(data, place);
          var now = new Date();
          status.textContent = "Updated " + now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) +
            " for " + lat.toFixed(2) + ", " + lon.toFixed(2) + ".";
        } catch (e) {
          status.textContent = "Weather error: " + String(e && e.message ? e.message : e);
        }
        $("refreshWeather").disabled = false;
      }, 20);
    }, function (err) {
      var msgs = {
        1: "Location permission denied. Allow Location for Vulture Mobile in Android settings, then tap again.",
        2: "Location is off or not available. Turn on Location in Android settings, then tap again.",
        3: "Location request timed out. Tap again."
      };
      status.textContent = (err && msgs[err.code]) || "Location failed. Turn on Location and try again.";
      $("refreshWeather").disabled = false;
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 300000 });
  }

  /* ---------------- VULTURE ---------------- */

  function getRepo() {
    var repo = pref("gh_repo", DEFAULT_REPO).trim();
    repo = repo.replace(/^https?:\/\/github\.com\//i, "").replace(/\.git$/i, "").replace(/\/+$/, "");
    return repo || DEFAULT_REPO;
  }

  function repoValid(repo) {
    return /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo);
  }

  function ghHeaders(token, json) {
    var h = { "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (json) h["Content-Type"] = "application/json";
    if (token) h["Authorization"] = "Bearer " + token;
    return h;
  }

  function setBootStatus(text, cls) {
    var el = $("bootStatus");
    el.textContent = text;
    el.className = "status small " + (cls || "");
  }

  async function refreshRuns() {
    if (state.runsLoading) return;
    state.runsLoading = true;
    var repo = getRepo();
    var token = pref("gh_token", "");
    var box = $("runsList");
    if (!repoValid(repo)) {
      box.textContent = "Repo name must look like owner/repo.";
      state.runsLoading = false;
      return;
    }
    box.textContent = "Loading...";
    var r = await request("GET", "https://api.github.com/repos/" + repo + "/actions/runs?per_page=5", ghHeaders(token, false), "");
    state.runsLoading = false;
    if (!r.ok) {
      if (r.status === 404) box.textContent = "Repo not found: " + repo;
      else if (r.status === 403) box.textContent = "GitHub rate limit or access denied (HTTP 403). Add a token.";
      else box.textContent = "Could not load runs (HTTP " + r.status + ").";
      return;
    }
    var data;
    try { data = JSON.parse(r.body); } catch (e) { box.textContent = "Bad response from GitHub."; return; }
    var runs = data.workflow_runs || [];
    if (!runs.length) {
      box.textContent = "No runs yet.";
      return;
    }
    box.innerHTML = "";
    for (var i = 0; i < runs.length; i++) {
      var run = runs[i];
      var status = run.status || "";
      var conc = run.conclusion || "";
      var stateText = status === "completed" ? (conc || "completed") : status;
      var cls = conc === "success" ? "ok" : (conc === "failure" || conc === "timed_out" ? "fail" : "run");
      var row = document.createElement("div");
      row.className = "run-item";
      var left = document.createElement("div");
      var t = document.createElement("div");
      t.className = "run-title";
      t.textContent = run.name || run.display_title || "Workflow run";
      var sub = document.createElement("div");
      sub.className = "run-sub";
      sub.textContent = (run.display_title && run.display_title !== run.name ? run.display_title + " - " : "") + " " + timeAgo(Date.parse(run.created_at));
      var st = document.createElement("div");
      st.className = "run-sub " + cls;
      st.textContent = stateText;
      left.appendChild(t);
      left.appendChild(sub);
      left.appendChild(st);
      var open = document.createElement("button");
      open.className = "btn small ghost";
      open.textContent = "Open";
      open.setAttribute("data-url", run.html_url || "");
      row.appendChild(left);
      row.appendChild(open);
      box.appendChild(row);
    }
  }

  function bootTraining() {
    var token = pref("gh_token", "");
    var repo = getRepo();
    if (!repoValid(repo)) {
      setBootStatus("Repo name must look like owner/repo.", "fail");
      return;
    }
    if (!token) {
      setBootStatus("Add a GitHub token below first. The token needs Actions read and write on " + repo + ".", "fail");
      return;
    }
    var btn = $("bootBtn");
    btn.disabled = true;
    setBootStatus("Sending boot command to GitHub...", "");
    setTimeout(async function () {
      var r = await request("POST",
        "https://api.github.com/repos/" + repo + "/actions/workflows/" + WORKFLOW_FILE + "/dispatches",
        ghHeaders(token, true),
        JSON.stringify({ ref: "main" }));
      btn.disabled = false;
      if (r.ok || r.status === 204) {
        setBootStatus("Vulture training booted. GitHub is starting the loop. It starts a training chunk when no run is active.", "ok");
        setTimeout(refreshRuns, 2500);
        setTimeout(refreshRuns, 8000);
      } else if (r.status === 401) {
        setBootStatus("GitHub rejected the token (401). Check the token and its permissions.", "fail");
      } else if (r.status === 403) {
        setBootStatus("Token has no permission to run workflows (403). Give it Actions: Read and write.", "fail");
      } else if (r.status === 404) {
        setBootStatus("Workflow or repo not found (404). Check the repo " + repo + " and that the token can access it.", "fail");
      } else if (r.status === 422) {
        setBootStatus("GitHub could not dispatch the workflow (422). " + String(r.body || "").slice(0, 160), "fail");
      } else {
        setBootStatus("Boot failed (HTTP " + r.status + "). " + String(r.body || r.error || "").replace(/\s+/g, " ").slice(0, 160), "fail");
      }
    }, 20);
  }

  /* ---------------- INIT ---------------- */

  function showTab(name) {
    var navs = document.querySelectorAll(".nav-btn");
    for (var i = 0; i < navs.length; i++) {
      navs[i].classList.toggle("active", navs[i].getAttribute("data-tab") === name);
    }
    var tabs = document.querySelectorAll(".tab");
    for (var j = 0; j < tabs.length; j++) {
      tabs[j].classList.toggle("active", tabs[j].id === "tab-" + name);
    }
    if (name === "weather" && !state.weatherLoaded) {
      state.weatherLoaded = true;
      loadWeather();
    }
    if (name === "vulture") refreshRuns();
  }

  function init() {
    var navs = document.querySelectorAll(".nav-btn");
    for (var i = 0; i < navs.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () { showTab(btn.getAttribute("data-tab")); });
      })(navs[i]);
    }

    var chips = document.querySelectorAll("#feedChips .chip");
    for (var c = 0; c < chips.length; c++) {
      (function (chip) {
        chip.addEventListener("click", function () {
          for (var x = 0; x < chips.length; x++) chips[x].classList.remove("active");
          chip.classList.add("active");
          state.filter = chip.getAttribute("data-filter");
          renderNews();
        });
      })(chips[c]);
    }

    $("refreshNews").addEventListener("click", function () { loadNews(); });
    $("briefBtn").addEventListener("click", function () { runBrief(); });
    $("askForm").addEventListener("submit", function (e) { e.preventDefault(); askQuestion(); });

    $("aiChatForm").addEventListener("submit", function (e) { e.preventDefault(); askAiChat(); });
    $("aiChatClear").addEventListener("click", function () {
      state.aiChat = [];
      $("aiChatLog").innerHTML = "";
      appendChatTo("aiChatLog", "bot", "Chat cleared. Ask anything.");
    });

    $("newsList").addEventListener("click", function (e) {
      var read = e.target.closest ? e.target.closest(".btn-read") : null;
      if (read) { openExternal(read.getAttribute("data-url")); return; }
      var det = e.target.closest ? e.target.closest(".btn-detail") : null;
      if (det) { aiDetail(parseInt(det.getAttribute("data-idx"), 10), det); }
    });

    $("aiEndpoint").value = pref("ai_endpoint", AI_DEFAULTS.endpoint);
    $("aiModel").value = pref("ai_model", AI_DEFAULTS.model);
    $("aiKey").value = pref("ai_key", "");
    $("aiTemperature").value = String(numPref("ai_temperature", AI_DEFAULTS.temperature, 0, 2));
    $("aiTopK").value = String(Math.round(numPref("ai_topk", AI_DEFAULTS.topK, 0, 1000)));
    $("aiSystem").value = pref("ai_system", AI_DEFAULTS.system);

    $("saveAi").addEventListener("click", function () {
      var ep = $("aiEndpoint").value.trim() || AI_DEFAULTS.endpoint;
      var md = $("aiModel").value.trim() || AI_DEFAULTS.model;
      var ky = $("aiKey").value.trim();
      var tv = parseFloat($("aiTemperature").value);
      if (isNaN(tv)) tv = AI_DEFAULTS.temperature;
      tv = Math.max(0, Math.min(2, tv));
      var kv = parseInt($("aiTopK").value, 10);
      if (isNaN(kv) || kv < 0) kv = 0;
      kv = Math.min(1000, kv);
      var sys = $("aiSystem").value.trim() || AI_DEFAULTS.system;
      savePref("ai_endpoint", ep);
      savePref("ai_model", md);
      savePref("ai_key", ky);
      savePref("ai_temperature", String(tv));
      savePref("ai_topk", String(kv));
      savePref("ai_system", sys);
      $("aiTemperature").value = String(tv);
      $("aiTopK").value = String(kv);
      $("aiSystem").value = sys;
      $("aiSaved").textContent = "Saved";
      setTimeout(function () { $("aiSaved").textContent = ""; }, 2000);
    });

    $("resetAi").addEventListener("click", function () {
      savePref("ai_endpoint", "");
      savePref("ai_model", "");
      savePref("ai_key", "");
      savePref("ai_temperature", "");
      savePref("ai_topk", "");
      savePref("ai_system", "");
      $("aiEndpoint").value = AI_DEFAULTS.endpoint;
      $("aiModel").value = AI_DEFAULTS.model;
      $("aiKey").value = "";
      $("aiTemperature").value = String(AI_DEFAULTS.temperature);
      $("aiTopK").value = String(AI_DEFAULTS.topK);
      $("aiSystem").value = AI_DEFAULTS.system;
      $("aiSaved").textContent = "Reset to defaults";
      setTimeout(function () { $("aiSaved").textContent = ""; }, 2000);
    });

    $("refreshWeather").addEventListener("click", function () {
      state.weatherLoaded = true;
      loadWeather();
    });

    $("ghToken").value = pref("gh_token", "");
    $("ghRepo").value = pref("gh_repo", DEFAULT_REPO);

    $("saveGh").addEventListener("click", function () {
      savePref("gh_token", $("ghToken").value.trim());
      savePref("gh_repo", $("ghRepo").value.trim());
      $("ghSaved").textContent = "Saved";
      setTimeout(function () { $("ghSaved").textContent = ""; }, 2000);
      refreshRuns();
    });

    $("clearGh").addEventListener("click", function () {
      savePref("gh_token", "");
      $("ghToken").value = "";
      $("ghSaved").textContent = "Token cleared";
      setTimeout(function () { $("ghSaved").textContent = ""; }, 2000);
    });

    $("bootBtn").addEventListener("click", bootTraining);
    $("refreshRuns").addEventListener("click", refreshRuns);
    $("openActions").addEventListener("click", function () {
      openExternal("https://github.com/" + getRepo() + "/actions/workflows/" + WORKFLOW_FILE);
    });

    $("runsList").addEventListener("click", function (e) {
      var open = e.target.closest ? e.target.closest("button[data-url]") : null;
      if (open) openExternal(open.getAttribute("data-url"));
    });

    window.addEventListener("nativeLocationPermission", function () { /* permission result handled by WebView */ });

    function updateClock() {
      var d = new Date();
      var hh = String(d.getHours()).padStart(2, "0");
      var mm = String(d.getMinutes()).padStart(2, "0");
      $("clock").textContent = hh + ":" + mm;
    }
    updateClock();
    setInterval(updateClock, 20000);
    setInterval(updateAiState, 1000);

    refreshRuns();
    loadNews();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
