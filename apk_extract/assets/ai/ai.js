(function () {
    "use strict";

    var $ = function (id) { return document.getElementById(id); };
    var msgs = $("msgs");
    var input = $("input");
    var btnSend = $("send");
    var btnModel = $("btnModel");
    var btnReadonly = $("btnReadonly");
    var jump = $("jump");
    var empty = $("empty");

    var ai = window._ai || null;
    var state = { loading: false };
    var follow = true; // 是否自动跟随到底部（只有用户拖动才改变）
    var cur = null; // 当前回合卡
    var curProvider = ""; // 当前服务商（展示用）
    var curConfigId = ""; // 当前会话使用的配置 id
    var readonly = false; // 只读/读写
    var MAX_UI_REASONING = 120000; // 思考正文最多渲染字符数，超出只保留提示，避免 DOM 无界增长
    var REVEAL_FRAMES = 8;         // 思考逐字揭示追赶系数：稳态滞后约 8 帧(~130ms)，调小更跟手
    var REVEAL_MAX_PER_FRAME = 800; // 每帧最多揭示字符数，防止单帧过重

    // ---------- 基础 ----------
    function el(tag, cls) { var e = document.createElement(tag); if (cls) e.className = cls; return e; }

    function esc(s) {
        return String(s == null ? "" : s)
            .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
            .replace(/"/g, "&quot;");
    }

    // 转义后把字面 <br>/<br/> 还原为真实换行（其它 HTML 仍安全）
    function brFix(escaped) {
        return escaped.replace(/&lt;br\s*\/?&gt;/gi, "<br/>");
    }

    function isNearBottom() {
        return msgs.scrollHeight - msgs.scrollTop - msgs.clientHeight < 48;
    }

    function scrollBottom(force) {
        if (!force && !follow) return;
        touchMoved = false; // 程序化滚动不算用户拖动，避免 scroll 事件误关跟随
        requestAnimationFrame(function () {
            msgs.scrollTop = msgs.scrollHeight;
            // 代码块/字体回流会改变高度，再补一次
            setTimeout(function () {
                if (force || follow) msgs.scrollTop = msgs.scrollHeight;
            }, 60);
        });
    }
    function setEmpty(show) { empty.style.display = show ? "flex" : "none"; }
    function setLoading(on) {
        state.loading = on;
        btnSend.textContent = on ? "停止" : "发送";
        btnSend.classList.toggle("stop", on);
    }

    // ---------- Markdown（简易、自包含） ----------
    function inline(t) {
        t = brFix(esc(t));
        t = t.replace(/`([^`]+)`/g, '<span class="inline-code">$1</span>');
        t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
        t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
        t = t.replace(/~~([^~]+)~~/g, "<del>$1</del>");
        t = t.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>');
        return t;
    }

    // 逐行内联后以 <br/> 连接（保证段内换行）
    function inlineLines(lines) {
        var out = [];
        for (var i = 0; i < lines.length; i++) out.push(inline(lines[i]));
        return out.join("<br/>");
    }

    // 表格辅助：按 | 拆单元格，去掉首尾竖线
    function splitRow(line) {
        var s = String(line).trim();
        if (s.charAt(0) === "|") s = s.slice(1);
        if (s.charAt(s.length - 1) === "|") s = s.slice(0, -1);
        return s.split("|").map(function (c) { return c.trim(); });
    }

    // 分隔行：每格形如 --- / :--- / ---: / :---:
    function isDelimRow(line) {
        if (line.indexOf("-") < 0) return false;
        var s = String(line).trim();
        if (s.charAt(0) === "|") s = s.slice(1);
        if (s.charAt(s.length - 1) === "|") s = s.slice(0, -1);
        var cells = s.split("|");
        if (!cells.length) return false;
        for (var k = 0; k < cells.length; k++) {
            if (!/^\s*:?-{1,}:?\s*$/.test(cells[k])) return false;
        }
        return true;
    }

    function alignAttr(a) { return a ? ' style="text-align:' + a + '"' : ""; }

    function mdToHtml(src) {
        var lines = String(src == null ? "" : src).replace(/\r\n/g, "\n").split("\n");
        var out = [], i = 0;
        while (i < lines.length) {
            var line = lines[i];
            var fence = line.match(/^\s*```(.*)$/);
            if (fence) {
                var lang = (fence[1] || "").trim();
                var buf = [];
                i++;
                while (i < lines.length && !/^\s*```/.test(lines[i])) { buf.push(lines[i]); i++; }
                i++;
                out.push('<pre><code class="lang-' + esc(lang) + '">' + esc(buf.join("\n")) + "</code></pre>");
                continue;
            }
            // 表格：当前行含 | 且下一行是含 | 的分隔行（避免把普通段落 + --- 误判为表格）
            if (line.indexOf("|") >= 0 && i + 1 < lines.length
                && lines[i + 1].indexOf("|") >= 0 && isDelimRow(lines[i + 1])) {
                var headers = splitRow(line);
                var aligns = splitRow(lines[i + 1]).map(function (c) {
                    var left = c.charAt(0) === ":", right = c.charAt(c.length - 1) === ":";
                    return (left && right) ? "center" : (right ? "right" : (left ? "left" : ""));
                });
                i += 2;
                var rows = [];
                while (i < lines.length && lines[i].indexOf("|") >= 0 && !/^\s*$/.test(lines[i])) {
                    rows.push(splitRow(lines[i])); i++;
                }
                var th = "<table><thead><tr>";
                for (var c1 = 0; c1 < headers.length; c1++) {
                    th += "<th" + alignAttr(aligns[c1]) + ">" + inline(headers[c1]) + "</th>";
                }
                th += "</tr></thead><tbody>";
                for (var r = 0; r < rows.length; r++) {
                    th += "<tr>";
                    for (var c2 = 0; c2 < headers.length; c2++) {
                        th += "<td" + alignAttr(aligns[c2]) + ">" + inline(rows[r][c2] || "") + "</td>";
                    }
                    th += "</tr>";
                }
                th += "</tbody></table>";
                out.push('<div class="table-wrap">' + th + "</div>");
                continue;
            }
            var h = line.match(/^(#{1,6})\s+(.*)$/);
            if (h) { var lv = h[1].length; out.push("<h" + lv + ">" + inline(h[2]) + "</h" + lv + ">"); i++; continue; }
            if (/^\s*([-*_])\s*\1\s*\1[\s\S]*$/.test(line) && line.replace(/[\s-*_]/g, "").length === 0) {
                out.push("<hr/>"); i++; continue;
            }
            if (/^\s*>\s?/.test(line)) {
                var q = [];
                while (i < lines.length && /^\s*>\s?/.test(lines[i])) { q.push(lines[i].replace(/^\s*>\s?/, "")); i++; }
                out.push("<blockquote>" + inlineLines(q) + "</blockquote>");
                continue;
            }
            if (/^\s*([-*]|\d+\.)\s+/.test(line)) {
                var ordered = /^\s*\d+\.\s+/.test(line);
                var items = [];
                while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
                    items.push("<li>" + inline(lines[i].replace(/^\s*([-*]|\d+\.)\s+/, "")) + "</li>");
                    i++;
                }
                out.push(ordered ? "<ol>" + items.join("") + "</ol>" : "<ul>" + items.join("") + "</ul>");
                continue;
            }
            if (/^\s*$/.test(line)) { i++; continue; }
            var para = [];
            while (i < lines.length && !/^\s*$/.test(lines[i])
                && !/^\s*```/.test(lines[i]) && !/^(#{1,6})\s+/.test(lines[i])
                && !/^\s*>\s?/.test(lines[i]) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i])) {
                para.push(lines[i]); i++;
            }
            out.push("<p>" + inlineLines(para) + "</p>");
        }
        return out.join("");
    }

    function fallbackCopy(txt) {
        try {
            var ta = document.createElement("textarea");
            ta.value = txt;
            ta.style.position = "fixed";
            ta.style.top = "-1000px";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.focus();
            ta.select();
            document.execCommand("copy");
            document.body.removeChild(ta);
        } catch (e) { }
    }

    function doCopy(txt) {
        // 1) 原生剪贴板（最稳，file:// WebView 也可用）
        try {
            if (window._ai && typeof window._ai.copy === "function") {
                window._ai.copy(txt);
                return;
            }
        } catch (e) { }
        // 2) Clipboard API（失败再兜底）
        try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(txt).then(function () { }, function () { fallbackCopy(txt); });
                return;
            }
        } catch (e) { }
        // 3) execCommand
        fallbackCopy(txt);
    }

    function decorate(root) {
        var pres = root.querySelectorAll("pre");
        for (var k = 0; k < pres.length; k++) {
            (function (pre) {
                if (pre.querySelector(".copybtn")) return;
                var btn = document.createElement("button");
                btn.className = "copybtn"; btn.type = "button"; btn.textContent = "复制";
                btn.onclick = function () {
                    var code = pre.querySelector("code");
                    doCopy(code ? code.textContent : pre.textContent);
                    btn.textContent = "已复制";
                    setTimeout(function () { btn.textContent = "复制"; }, 1200);
                };
                pre.appendChild(btn);
            })(pres[k]);
        }
    }

    function renderMarkdown(node, text) { node.innerHTML = mdToHtml(text); decorate(node); }
    function brToHtml(text) { return brFix(esc(text)).replace(/\n/g, "<br/>"); }

    // ---------- 回合卡 ----------
    function createTurn() {
        var card = el("div", "turn");

        var reasoning = el("div", "reasoning");
        reasoning.hidden = true;
        reasoning.innerHTML = '<div class="reasoning-head"><span class="rlabel">💭 思考过程</span><span class="rcaret">▸</span></div><div class="reasoning-body"></div>';
        var rbody = reasoning.querySelector(".reasoning-body");

        var tools = el("div", "tools");
        tools.hidden = true;

        var bubble = el("div", "bubble");

        var meta = el("div", "meta");
        meta.hidden = true;

        card.appendChild(reasoning);
        card.appendChild(tools);
        card.appendChild(bubble);
        card.appendChild(meta);
        msgs.appendChild(card);
        setEmpty(false);

        var h = {
            card: card, reasoning: reasoning,
            reasoningBody: rbody,
            tools: tools, bubble: bubble, meta: meta,
            labels: [], raw: "", reasoningStart: 0, reasoningEnd: 0,
            rNode: null, rAccepted: 0, rTruncated: false, rOmitted: 0, rMarker: null,
            rBuf: "", rPos: 0, rRevealScheduled: false,
            rScrollScheduled: false, rFollow: true, rTouchMoved: false
        };

        // 点击头部展开/收起；展开时自动贴底
        reasoning.querySelector(".reasoning-head").onclick = function () {
            reasoning.classList.toggle("open");
            var c = reasoning.querySelector(".rcaret");
            if (c) c.textContent = reasoning.classList.contains("open") ? "▾" : "▸";
            if (reasoning.classList.contains("open")) {
                h.rFollow = true;
                scheduleRScroll(h);
            }
        };
        // 仅用户触屏拖动才改变跟随；程序化滚动不打断
        rbody.addEventListener("touchstart", function () { h.rTouchMoved = false; });
        rbody.addEventListener("touchmove", function () {
            h.rTouchMoved = true;
            h.rFollow = isRAtBottom(h);
        });
        rbody.addEventListener("scroll", function () {
            if (h.rTouchMoved) h.rFollow = isRAtBottom(h);
        });

        return h;
    }

    function isRAtBottom(h) {
        var el = h.reasoningBody;
        return (el.scrollHeight - el.scrollTop - el.clientHeight) < 24;
    }

    // 下一帧贴底（布局完成后再设 scrollTop，避免 WebView 同 tick 忽略）
    function scheduleRScroll(h) {
        if (!h.rFollow || h.rScrollScheduled) return;
        h.rScrollScheduled = true;
        requestAnimationFrame(function () {
            h.rScrollScheduled = false;
            if (!h.rFollow) return;
            h.reasoningBody.scrollTop = h.reasoningBody.scrollHeight;
        });
    }

    // 逐字揭示：把缓冲文本按帧吐出（积压越多每帧吐越多，稳态只落后 ~REVEAL_FRAMES 帧）
    function scheduleReveal(h) {
        if (h.rRevealScheduled) return;
        h.rRevealScheduled = true;
        requestAnimationFrame(function () { revealStep(h); });
    }

    function revealStep(h) {
        h.rRevealScheduled = false;
        var pending = h.rBuf.length - h.rPos;
        if (pending <= 0) {
            h.rBuf = "";
            h.rPos = 0;
            return;
        }
        var n = Math.ceil(pending / REVEAL_FRAMES);
        if (n < 1) n = 1;
        if (n > REVEAL_MAX_PER_FRAME) n = REVEAL_MAX_PER_FRAME;
        if (n > pending) n = pending;
        h.rNode.appendData(h.rBuf.substr(h.rPos, n));
        h.rPos += n;
        if (h.rFollow) {
            h.reasoningBody.scrollTop = h.reasoningBody.scrollHeight; // 同帧贴底，省一次回流
        }
        if (h.rBuf.length - h.rPos > 0) {
            scheduleReveal(h);
        } else {
            h.rBuf = "";
            h.rPos = 0;
        }
    }

    // 立即把剩余缓冲吐完（收尾用，保证隐藏前不丢字）
    function flushReasoning(h) {
        if (!h) return;
        if (h.rNode && h.rBuf.length > h.rPos) {
            h.rNode.appendData(h.rBuf.substr(h.rPos));
        }
        h.rBuf = "";
        h.rPos = 0;
    }

    function reasoningLabel(h, text) {
        var l = h.reasoning.querySelector(".rlabel");
        if (l) l.textContent = text;
    }

    // 结束思考：记录用时、更新头部、自动收起
    function finishReasoning(h) {
        if (!h || !h.reasoningStart || h.reasoningEnd) return;
        h.reasoningEnd = Date.now();
        var secs = Math.round((h.reasoningEnd - h.reasoningStart) / 100) / 10;
        reasoningLabel(h, "💭 已思考 · 用时 " + secs + "s");
        // 收起前先把缓冲吐完，再贴底，保证不丢字、展开即末尾
        flushReasoning(h);
        try {
            h.reasoningBody.scrollTop = h.reasoningBody.scrollHeight;
        } catch (e) { }
        h.reasoning.classList.remove("open");
        var c = h.reasoning.querySelector(".rcaret");
        if (c) c.textContent = "▸";
    }

    // 思考文本先入缓冲，再由 revealStep 每帧逐字吐出（避免 O(n^2) 与块状刷新）
    function appendReasoning(h, text) {
        if (!text) return;
        if (!h.rNode) {
            h.rNode = document.createTextNode("");
            h.reasoningBody.appendChild(h.rNode);
        }
        if (!h.rTruncated) {
            var room = MAX_UI_REASONING - h.rAccepted;
            if (text.length <= room) {
                h.rBuf += text;
                h.rAccepted += text.length;
            } else {
                if (room > 0) {
                    h.rBuf += text.slice(0, room);
                    h.rAccepted += room;
                }
                h.rTruncated = true;
                h.rOmitted = text.length - Math.max(0, room);
                h.rMarker = document.createTextNode("");
                h.reasoningBody.appendChild(h.rMarker);
                updateTruncMark(h);
            }
        } else {
            h.rOmitted += text.length;
            updateTruncMark(h);
        }
        scheduleReveal(h);
    }

    function updateTruncMark(h) {
        if (h.rMarker) h.rMarker.data = "\n…（思考过长，已省略后续 " + h.rOmitted + " 字）";
    }

    function renderTools(h, done) {
        if (!h.labels.length) { h.tools.hidden = true; return; }
        h.tools.hidden = false;
        h.tools.innerHTML = "";
        if (h.labels.length === 1) {
            var c = el("div", "toolcard" + (done ? " done" : ""));
            c.innerHTML = '<span class="dot"></span>' + esc(h.labels[0]);
            h.tools.appendChild(c);
            return;
        }
        var sum = el("div", "tools-summary");
        sum.innerHTML = "🔧 工具 " + h.labels.length + " 次 · 最近：" +
            esc(h.labels[h.labels.length - 1]) + ' <span class="caret">▸</span>';
        var list = el("div", "tools-list");
        list.hidden = true;
        var order = [], map = {};
        h.labels.forEach(function (l) {
            if (map[l] == null) { map[l] = 0; order.push(l); }
            map[l]++;
        });
        order.forEach(function (l) {
            var row = el("div", "tool-line");
            row.textContent = l + (map[l] > 1 ? (" ×" + map[l]) : "");
            list.appendChild(row);
        });
        sum.onclick = function () {
            list.hidden = !list.hidden;
            sum.querySelector(".caret").textContent = list.hidden ? "▸" : "▾";
        };
        h.tools.appendChild(sum);
        h.tools.appendChild(list);
    }

    // ---------- 历史 ----------
    function addUser(text) {
        var wrap = el("div", "msg user");
        var b = el("div", "bubble");
        // 用 Markdown 渲染：保证换行，选中内容（含 ``` 代码块）也好看
        renderMarkdown(b, text);
        wrap.appendChild(b);
        msgs.appendChild(wrap);
        setEmpty(false);
    }

    function renderHistory(list) {
        msgs.innerHTML = "";
        cur = null;
        if (!list || !list.length) { setEmpty(true); return; }
        var turn = null;
        for (var i = 0; i < list.length; i++) {
            var m = list[i];
            var role = m.role;
            if (role === "system") continue;
            if (role === "user") { turn = null; addUser(m.content); continue; }
            if (role === "assistant") {
                if (!turn) turn = createTurn();
                var tcs = m.tool_calls;
                if (tcs && tcs.length) {
                    for (var t = 0; t < tcs.length; t++) {
                        var nm = (tcs[t].function && tcs[t].function.name) || "工具";
                        turn.labels.push(nm);
                    }
                    renderTools(turn, true);
                }
                if (m.content && String(m.content).trim()) {
                    renderMarkdown(turn.bubble, m.content);
                }
                continue;
            }
            // tool 结果：并入当前回合，不单独展示
        }
        setEmpty(msgs.children.length === 0);
        scrollBottom(true);
    }

    // ---------- 事件 ----------
    window.AiUI = {
        event: function (json) {
            var ev;
            try { ev = (typeof json === "string") ? JSON.parse(json) : json; } catch (e) { return; }
            handle(ev);
        }
    };

    function handle(ev) {
        switch (ev.type) {
            case "theme":
                document.documentElement.setAttribute("data-theme", ev.dark ? "dark" : "light");
                break;
            case "open_sessions":
                openSessionsSheet();
                break;
            case "stream_start":
                setLoading(true);
                cur = createTurn();
                cur.bubble.innerHTML = '<span class="cursor"></span>';
                scrollBottom(true);
                break;
            case "reasoning_delta":
                if (!cur) cur = createTurn();
                if (!cur.reasoningStart) cur.reasoningStart = Date.now();
                cur.reasoning.hidden = false;
                if (!cur.reasoning.classList.contains("open")) {
                    cur.reasoning.classList.add("open");
                    var rc = cur.reasoning.querySelector(".rcaret");
                    if (rc) rc.textContent = "▾";
                }
                reasoningLabel(cur, "💭 思考中…");
                appendReasoning(cur, ev.text || "");
                scrollBottom();
                break;
            case "tool_start":
                if (!cur) cur = createTurn();
                cur.labels.push(ev.label || ev.name || "工具");
                renderTools(cur, false);
                scrollBottom();
                break;
            case "stream_delta":
                if (!cur) cur = createTurn();
                finishReasoning(cur);
                cur.raw += (ev.text || "");
                scheduleStream();
                break;
            case "stream_end":
                if (cur) {
                    finishReasoning(cur);
                    renderTools(cur, true);
                    renderMarkdown(cur.bubble, ev.text != null ? ev.text : cur.raw);
                    if (ev.elapsedMs) {
                        cur.meta.hidden = false;
                        cur.meta.textContent = "⏱ " + (Math.round(ev.elapsedMs / 100) / 10) + "s";
                    }
                }
                cur = null;
                setLoading(false);
                scrollBottom();
                break;
            case "error":
                if (!cur) cur = createTurn();
                finishReasoning(cur);
                renderTools(cur, true);
                renderMarkdown(cur.bubble, (ev.partial && ev.partial.length) ? ev.partial : "");
                if (ev.message) {
                    var e2 = el("div", "err"); e2.textContent = "⚠ " + ev.message;
                    cur.card.appendChild(e2);
                }
                cur = null;
                setLoading(false);
                scrollBottom(true);
                break;
            case "confirm_request":
                showConfirm(ev);
                break;
        }
    }

    var streamScheduled = false;
    function scheduleStream() {
        if (streamScheduled) return;
        streamScheduled = true;
        requestAnimationFrame(function () {
            streamScheduled = false;
            if (!cur) return;
            cur.bubble.innerHTML = brToHtml(cur.raw) + '<span class="cursor"></span>';
            scrollBottom();
        });
    }

    // ---------- 确认弹窗 ----------
    var confirmReq = null;   // 原生写文件确认的 reqId
    var confirmCb = null;    // 页面内通用确认回调
    function showConfirmDialog(title, msg, noText, yesText) {
        $("confirmTitle").textContent = title || "确认";
        $("confirmMsg").textContent = msg || "";
        $("confirmNo").textContent = noText || "拒绝";
        $("confirmYes").textContent = yesText || "允许";
        $("confirm").hidden = false;
    }
    function showConfirm(ev) {
        confirmReq = ev.reqId; confirmCb = null;
        showConfirmDialog(ev.title, ev.message);
    }
    function askConfirm(title, msg, cb, noText, yesText) {
        confirmReq = null; confirmCb = cb;
        showConfirmDialog(title, msg, noText, yesText);
    }
    // 重命名会话
    var renameId = null;
    function askRename(id, title) {
        renameId = id;
        $("renameInput").value = title || "";
        $("rename").hidden = false;
        try {
            $("renameInput").focus();
            $("renameInput").setSelectionRange(0, 9999);
        } catch (e) { }
    }
    $("renameNo").onclick = function () {
        $("rename").hidden = true;
        renameId = null;
    };
    $("renameYes").onclick = function () {
        var v = $("renameInput").value.trim();
        $("rename").hidden = true;
        var id = renameId;
        renameId = null;
        if (!v || !id) return;
        if (ai) try { ai.renameSession(id, v); } catch (e) { }
        openSessionsSheet();
    };

    $("confirmYes").onclick = function () { replyConfirm(true); };
    $("confirmNo").onclick = function () { replyConfirm(false); };
    function replyConfirm(ok) {
        $("confirm").hidden = true;
        if (confirmReq && ai) { try { ai.confirmReply(confirmReq, ok); } catch (e) { } }
        var cb = confirmCb;
        confirmReq = null; confirmCb = null;
        if (cb) { try { cb(ok); } catch (e) { } }
    }

    // ---------- 输入 ----------
    function autoGrow() {
        input.style.height = "auto";
        input.style.height = Math.min(input.scrollHeight, 120) + "px";
    }
    input.addEventListener("input", autoGrow);
    btnSend.onclick = function () {
        if (state.loading) { if (ai) try { ai.stop(); } catch (e) { } return; }
        var text = input.value.trim();
        if (!text) return;
        input.value = ""; autoGrow();
        follow = true; jump.hidden = true;
        addUser(text);
        scrollBottom(true);
        setTimeout(function () { scrollBottom(true); }, 150);
        if (ai) try { ai.send(text); } catch (e) { }
    };

    // ---------- 滚动 ----------
    jump.onclick = function () { follow = true; scrollBottom(true); jump.hidden = true; };
    // 仅“用户拖动”才改变跟随；程序化滚动 / 键盘尺寸变化不打断
    var touchMoved = false;
    msgs.addEventListener("touchstart", function () { touchMoved = false; });
    msgs.addEventListener("touchmove", function () {
        touchMoved = true;
        follow = isNearBottom();
        jump.hidden = follow;
    });
    msgs.addEventListener("scroll", function () {
        if (touchMoved) {
            follow = isNearBottom();
            jump.hidden = follow;
        }
    });

    // ---------- 会话 / 模型 ----------
    function openSessionsSheet() {
        var list = [];
        if (ai) { try { list = JSON.parse(ai.sessionsList() || "[]"); } catch (e) { } }
        var box = $("sessionList");
        box.innerHTML = "";
        if (!list || !list.length) {
            box.innerHTML = '<div class="sheet-item"><div class="t">暂无会话</div></div>';
        }
        (list || []).forEach(function (s) {
            var item = el("div", "sheet-item" + (s.active ? " active" : ""));
            item.innerHTML = '<div class="t"><div class="tt">' + esc(s.title || "新会话") +
                '</div><div class="ts">' + esc(s.time || "") + "</div></div>" +
                '<button class="act" data-ren="' + esc(s.id) + '">重命名</button>' +
                '<button class="act" data-del="' + esc(s.id) + '">删除</button>';
            item.onclick = function (e) {
                if (e.target && (e.target.getAttribute("data-ren") || e.target.getAttribute("data-del"))) return;
                if (ai) try { ai.loadSession(s.id); } catch (err) { }
                $("drawer").hidden = true;
                refreshFromInit();
            };
            item.querySelector("[data-ren]").onclick = function (e) {
                e.stopPropagation();
                askRename(s.id, s.title || "新会话");
            };
            item.querySelector("[data-del]").onclick = function (e) {
                e.stopPropagation();
                askConfirm("删除会话", "确定删除「" + (s.title || "新会话") + "」吗？", function (ok) {
                    if (!ok) return;
                    if (ai) try { ai.deleteSession(s.id); } catch (err) { }
                    refreshFromInit();
                    openSessionsSheet();
                });
            };
            box.appendChild(item);
        });
        $("drawer").hidden = false;
    }

    $("btnNew").onclick = function () {
        if (ai) try { ai.newSession(); } catch (e) { }
        $("drawer").hidden = true;
        refreshFromInit();
    };
    $("btnClear").onclick = function () {
        askConfirm("清空会话", "确定清空该项目的全部 AI 会话吗？", function (ok) {
            if (!ok) return;
            if (ai) try { ai.clearSessions(); } catch (e) { }
            $("drawer").hidden = true;
            refreshFromInit();
        });
    };

    function applyReadonly(on) {
        readonly = !!on;
        btnReadonly.classList.toggle("on", readonly);
        btnReadonly.textContent = readonly ? "只读" : "读写";
    }

    btnReadonly.onclick = function () {
        applyReadonly(!readonly);
        if (ai) try { ai.setReadonly(readonly); } catch (e) { }
    };

    btnModel.onclick = function () {
        var list = [];
        if (ai) { try { list = JSON.parse(ai.models() || "[]"); } catch (e) { } }
        // 兼容旧格式 {provider: model}
        if (list && !Array.isArray(list) && typeof list === "object") {
            var conv = [];
            Object.keys(list).forEach(function (k) { conv.push({ id: k, provider: "", name: k, model: list[k] }); });
            list = conv;
        }
        if (!list || !list.length) {
            askConfirm("尚未配置模型", "还没有可用的模型配置，是否前往添加？",
                function (ok) { if (ok && ai) { try { ai.openConfig(); } catch (e) { } } },
                "取消", "去配置");
            return;
        }
        var box = $("modelList");
        box.innerHTML = "";

        var lastProvider = null;
        list.forEach(function (m) {
            var pv = m.provider || "";
            if (pv && pv !== lastProvider) {
                lastProvider = pv;
                var head = el("div", "sheet-group");
                head.textContent = pv;
                box.appendChild(head);
            }
            var active = m.id && m.id === curConfigId;
            var item = el("div", "sheet-item" + (active ? " active" : ""));
            item.innerHTML = '<div class="t"><div class="tt">' + esc(m.name || m.model || "未命名") +
                '</div><div class="ts">' + esc(m.model || "") + "</div></div>" +
                (active ? '<span class="check">✓</span>' : "");
            item.onclick = function () {
                if (ai) try { ai.setModel(m.id); } catch (e) { }
                curConfigId = m.id;
                $("modelSheet").hidden = true;
                refreshFromInit();
            };
            box.appendChild(item);
        });

        var cfg = el("div", "sheet-item");
        cfg.innerHTML = '<div class="t"><div class="tt">配置助手…</div>' +
            '<div class="ts">新增 / 修改模型配置</div></div>';
        cfg.onclick = function () {
            if (ai) try { ai.openConfig(); } catch (e) { }
            $("modelSheet").hidden = true;
        };
        box.appendChild(cfg);
        $("modelSheet").hidden = false;
    };

    document.querySelectorAll("[data-close]").forEach(function (m) {
        m.onclick = function () { m.parentNode.hidden = true; };
    });

    // ---------- 初始化 ----------
    function refreshFromInit() {
        var data = null;
        if (ai) { try { data = JSON.parse(ai.init() || "{}"); } catch (e) { } }
        if (!data) return;
        document.documentElement.setAttribute("data-theme", data.dark ? "dark" : "light");
        curProvider = data.provider || "";
        curConfigId = data.configId || "";
        var label = data.configName || data.model || "";
        var hasModel = !!(label && String(label).trim());
        $("modelName").textContent = hasModel ? label : "未配置";
        btnModel.classList.toggle("attention", !hasModel);
        applyReadonly(!!data.readonly);
        renderHistory(data.messages || []);
    }

    function boot() {
        if (!window._ai) { setTimeout(boot, 120); return; }
        ai = window._ai;
        refreshFromInit();
    }
    boot();
})();
