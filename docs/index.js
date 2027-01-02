(() => {
  const root = document.documentElement;
  const isZh = root.dataset.defaultLang === "zh" || (root.lang || "").toLowerCase().startsWith("zh");
  const $ = (id) => document.getElementById(id);
  const SCHEMA = '#"{"type":"object","required":["a","b"],"properties":{"a":{"type":"integer"},"b":{"type":"integer"}},"additionalProperties":false}"#';
  const SRV_NEW = 'mcp.McpServer.New(mcp.Implementation{ name: "lin-mcp-server"; version: "0.1.0" }, mcp.McpLimits.Default())';

  const toastEl = $("toast");
  let toastTimer = 0;
  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove("show"), 1800);
  }

  async function copyText(text, btn) {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.cssText = "position:fixed;opacity:0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
    }
    if (btn) {
      btn.classList.add("copied");
      setTimeout(() => btn.classList.remove("copied"), 1500);
    }
    showToast(isZh ? "已复制到剪贴板" : "Copied to clipboard");
  }

  const themeBtn = $("themeBtn");
  if (themeBtn) {
    themeBtn.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      root.dataset.theme = next;
      try { localStorage.setItem("lin-doc-theme", next); } catch {}
    });
  }

  const menuBtn = $("menuBtn");
  const mainNav = $("mainNav");
  if (menuBtn && mainNav) {
    menuBtn.addEventListener("click", () => {
      menuBtn.setAttribute("aria-expanded", String(mainNav.classList.toggle("open")));
    });
    mainNav.querySelectorAll("a").forEach((a) => a.addEventListener("click", () => {
      mainNav.classList.remove("open");
      menuBtn.setAttribute("aria-expanded", "false");
    }));
  }

  document.querySelectorAll("[data-copy]").forEach((btn) => {
    btn.addEventListener("click", () => copyText(btn.getAttribute("data-copy") || "", btn));
  });

  const HERO = {
    quickstart: [
      isZh ? "Sans-IO 内存握手 + Schema 校验" : "Sans-IO in-memory handshake + schema guard",
      `import mcp\nimport std.json\n\nfun AddHandler(args: json.Value) -> mcp.ToolResult ! mcp.McpError {\n\tlet m = match args {\n\t\t.Obj(mm) => mm\n\t\t_ => return .Err(mcp.McpError.New(.InvalidParams, "arguments must be an object"))\n\t}\n\tlet a = match m.Get("a") { .Some(.Int(n)) => n; _ => 0 }\n\tlet b = match m.Get("b") { .Some(.Int(n)) => n; _ => 0 }\n\t.Ok(mcp.ToolResult.Text((a + b).ToString()))\n}\n\npub fun Main() {\n\tlet server = ${SRV_NEW}\n\tlet schema = ${SCHEMA}\n\t_ = server.RegisterTool(mcp.NewTool("add", "Add two integers", schema), AddHandler)\n\n\tlet client = mcp.McpClient.New()\n\tlet initReq = match client.InitializeRequest() { .Ok(s) => s; .Err(_) => "" }\n\tlet initReply = match server.HandleMessage(initReq) { .Some(s) => s; .None => "" }\n\t_ = client.HandleMessage(initReply)\n\tlet notif = match client.InitializedNotification() { .Ok(s) => s; .Err(_) => "" }\n\t_ = server.HandleMessage(notif)\n\n\tlet callReq = match client.CallToolRequest("add", json.Value.Obj(["a": json.Value.Int(2), "b": json.Value.Int(3)])) { .Ok(s) => s; .Err(_) => "" }\n\tlet callReply = match server.HandleMessage(callReq) { .Some(s) => s; .None => "" }\n\tPrintln(callReply)\n}`
    ],
    stdio: [
      isZh ? "stdio 有界分帧 · 仅向 stdout 写协议帧" : "Bounded StdioFramer · protocol-only stdout",
      `import mcp\nimport std.json\nimport std.os\n\npub fun Main() -> I64 {\n\tlet server = ${SRV_NEW}\n\tlet schema = ${SCHEMA}\n\t_ = server.RegisterTool(mcp.NewTool("add", "Add two integers", schema), AddHandler)\n\n\t// Reads NDJSON from stdin; writes ONLY JSON-RPC frames to stdout.\n\tmatch mcp.ServeStdio(server) {\n\t\t.Ok(_) => 0\n\t\t.Err(e) => { os.WriteStderr("stdio loop failed: " + e.ToString() + "\\n"); 1 }\n\t}\n}`
    ],
    http: [
      isZh ? "Streamable HTTP/SSE · 回环 Origin 校验" : "Streamable HTTP/SSE · loopback Origin guard",
      `import mcp\nimport std.http\n\n// Mount on std.http.Server (endpoint "/mcp", loopback Origin policy):\nlet adapter = mcp.HttpAdapter.New()\nlet handler = (req: http.Request) => adapter.HandleStd(server, req)\n// srv.Serve(handler)\n\n// Or framework-neutral (e.g. grove.web):\n// let resp = adapter.Handle(server, mcp.HttpRequest{\n// \tmethod: "POST"; path: "/mcp"\n// \theaders: ["content-type": "application/json", "accept": "text/event-stream"]\n// \tbody: rawJsonRpc\n// })`
    ],
    smart: [
      isZh ? "smart-http ^0.2.0 · 4.3 us 中位延迟" : "smart-http ^0.2.0 · 4.3 us median ServeHttp",
      `import mcp\n\n// Unlimited keep-alive, bounded body, RFC 9112 smuggling defense,\n// and auth header zeroization via lin-community/smart-http ^0.2.0:\nlet server = ${SRV_NEW}\nlet smartAdapter = mcp.SmartMcpHttpAdapter.New(server)\n// var smartSrv = smartAdapter.ListenAndStart("127.0.0.1", 8080u16)`
    ]
  };

  const heroCodeEl = document.querySelector("#heroCode code");
  const heroFootTag = $("heroFootTag");
  const heroCopyBtn = $("heroCopyBtn");
  const heroTabs = document.querySelectorAll("[data-hero-tab]");
  let activeHeroTab = "quickstart";

  function renderHero(key) {
    const [tag, code] = HERO[key] || HERO.quickstart;
    activeHeroTab = key;
    if (heroCodeEl) heroCodeEl.textContent = code;
    if (heroFootTag) heroFootTag.textContent = tag;
    heroTabs.forEach((b) => {
      const on = b.getAttribute("data-hero-tab") === key;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", String(on));
    });
  }
  heroTabs.forEach((b) => b.addEventListener("click", () => renderHero(b.getAttribute("data-hero-tab"))));
  if (heroCopyBtn) heroCopyBtn.addEventListener("click", () => copyText(HERO[activeHeroTab][1], heroCopyBtn));
  if (heroCodeEl) renderHero("quickstart");

  const builder = $("builder");
  if (!builder) return;

  const st = { transport: "stdio", proto: "2025-06-18", caps: { tools: true, resources: true, prompts: false }, wire: "init" };
  const serverCodeEl = document.querySelector("#builderServerCode code");
  const rpcCodeEl = document.querySelector("#builderRpcCode code");
  const serverTitleEl = $("builderServerTitle");
  const rpcTitleEl = $("builderRpcTitle");
  const summaryEl = $("builderSummary");

  function buildServer() {
    const out = ["import mcp"];
    if (st.caps.tools) out.push("import std.json");
    if (st.transport === "stdio") out.push("import std.os");
    if (st.transport === "http") out.push("import std.http");
    out.push("", "pub fun BuildMcpServer() -> mcp.McpServer {", `\tlet server = ${SRV_NEW}`);
    if (st.caps.tools) {
      out.push(`\tlet schema = ${SCHEMA}`, '\t_ = server.RegisterTool(mcp.NewTool("add", "Add two integers", schema), AddHandler)');
    }
    if (st.caps.resources) {
      out.push('\t_ = server.RegisterResource(mcp.NewResource("docs://readme", "README", "Example resource", "text/plain"), ReadmeHandler)');
    }
    if (st.caps.prompts) {
      out.push('\tlet pargs: List[mcp.PromptArgument] = [mcp.NewPromptArgument("who", "Recipient name", false)]', '\t_ = server.RegisterPrompt(mcp.NewPrompt("greet", "Greeting prompt", pargs), GreetHandler)');
    }
    out.push("\tserver", "}", "");
    if (st.transport === "stdio") {
      out.push("pub fun Main() -> I64 {", "\tlet server = BuildMcpServer()", "\tmatch mcp.ServeStdio(server) {", "\t\t.Ok(_) => 0", '\t\t.Err(e) => { os.WriteStderr("stdio failed: " + e.ToString() + "\\n"); 1 }', "\t}", "}");
    } else if (st.transport === "http") {
      out.push('// Mount on std.http.Server (endpoint "/mcp", loopback Origin policy):', "let server = BuildMcpServer()", "let adapter = mcp.HttpAdapter.New()", "let handler = (req: http.Request) => adapter.HandleStd(server, req)", "// srv.Serve(handler)");
    } else {
      out.push("// Streamable HTTP on smart-http ^0.2.0 (4.3 us ServeHttp):", "let server = BuildMcpServer()", "let smartAdapter = mcp.SmartMcpHttpAdapter.New(server)", '// var smartSrv = smartAdapter.ListenAndStart("127.0.0.1", 8080u16)');
    }
    return out.join("\n");
  }

  function buildWire() {
    const caps = {};
    if (st.caps.tools) caps.tools = { listChanged: false };
    if (st.caps.resources) caps.resources = { subscribe: false, listChanged: false };
    if (st.caps.prompts) caps.prompts = { listChanged: false };
    const isHttp = st.transport !== "stdio";
    const hdr = isHttp ? "POST /mcp HTTP/1.1\nHost: 127.0.0.1:8080\nOrigin: http://localhost:3000\nContent-Type: application/json\nAccept: application/json\n\n" : "";
    const j = (o, p) => JSON.stringify(o, null, p ? 2 : 0);
    const rpcErr = (id, msg, p) => j({ jsonrpc: "2.0", id, error: { code: -32602, message: msg } }, p);

    if (st.wire === "init") {
      const req = j({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: st.proto, capabilities: {}, clientInfo: { name: "lin-mcp-client", version: "0.1.0" } } });
      const res = j({ jsonrpc: "2.0", id: 1, result: { protocolVersion: st.proto, capabilities: caps, serverInfo: { name: "lin-mcp-server", version: "0.1.0" } } }, 1);
      const notif = j({ jsonrpc: "2.0", method: "notifications/initialized" });
      return `// 1) Client -> Server (${st.transport})\n${hdr}${req}\n\n// 2) Server -> Client (InitReceived)\n${isHttp ? "HTTP/1.1 200 OK\nContent-Type: application/json\n\n" : ""}${res}\n\n// 3) Client -> Server (Ready; ${isHttp ? "HTTP 202 Accepted" : "no stdout reply"})\n${notif}`;
    }
    if (st.wire === "tool_ok") {
      const req = j({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "add", arguments: { a: 2, b: 3 } } });
      const res = st.caps.tools ? j({ id: 2, result: { isError: false, content: [{ type: "text", text: "5" }] }, jsonrpc: "2.0" }) : rpcErr(2, "unknown tool: add");
      return `// Client -> Server (compiled json-schema validated)\n${hdr}${req}\n\n// Server -> Client\n${res}`;
    }
    if (st.wire === "tool_err") {
      const req = j({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "add", arguments: { a: "not-an-int", b: 3, extra: true } } });
      return `// Schema-invalid input — handler NEVER runs\n${hdr}${req}\n\n// Server -> Client (-32602 Invalid params)\n${rpcErr(3, "invalid tool arguments (blocked before handler)", 1)}`;
    }
    if (st.wire === "resource") {
      const req = j({ jsonrpc: "2.0", id: 4, method: "resources/read", params: { uri: "docs://readme" } });
      const res = st.caps.resources ? j({ jsonrpc: "2.0", id: 4, result: { contents: [{ uri: "docs://readme", mimeType: "text/plain", text: "Lin MCP stdio example resource." }] } }, 1) : rpcErr(4, "unknown resource: docs://readme");
      return `// Client -> Server\n${hdr}${req}\n\n// Server -> Client\n${res}`;
    }
    if (st.wire === "prompt") {
      const req = j({ jsonrpc: "2.0", id: 5, method: "prompts/get", params: { name: "greet", arguments: { who: "Lin" } } });
      const res = st.caps.prompts ? j({ jsonrpc: "2.0", id: 5, result: { description: "Greeting prompt", messages: [{ role: "user", content: { type: "text", text: "Hello, Lin!" } }] } }, 1) : rpcErr(5, "unknown prompt: greet");
      return `// Client -> Server\n${hdr}${req}\n\n// Server -> Client\n${res}`;
    }
    return `// DNS-rebinding defense (HttpAdapter / SmartMcpHttpAdapter)\nPOST /mcp HTTP/1.1\nHost: 127.0.0.1:8080\nOrigin: https://evil.example\nContent-Type: application/json\n\n{"jsonrpc":"2.0","id":6,"method":"ping"}\n\n// Rejected before JSON parse\nHTTP/1.1 403 Forbidden\nContent-Type: application/json\n\n{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"origin not allowed"}}`;
  }

  function syncGroup(sel, activeFn) {
    builder.querySelectorAll(sel).forEach((b) => {
      const on = activeFn(b);
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
      const s = b.querySelector(".cap-state");
      if (s) s.textContent = on ? "ON" : "OFF";
    });
  }

  function renderBuilder() {
    if (serverCodeEl) serverCodeEl.textContent = buildServer();
    if (rpcCodeEl) rpcCodeEl.textContent = buildWire();
    if (serverTitleEl) serverTitleEl.textContent = st.transport === "stdio" ? "examples/stdio_server.lin" : "src/http_server.lin";
    if (rpcTitleEl) rpcTitleEl.textContent = st.transport === "stdio" ? "NDJSON stdio wire" : "Streamable HTTP / JSON-RPC 2.0";
    const enabled = Object.keys(st.caps).filter((k) => st.caps[k]);
    const capText = enabled.length ? enabled.join(", ") : (isZh ? "仅 ping / 握手" : "ping / handshake only");
    if (summaryEl) {
      summaryEl.innerHTML = isZh
        ? `<span>传输: <strong>${st.transport}</strong></span><span>&middot;</span><span>协议: <strong>${st.proto}</strong></span><span>&middot;</span><span>能力: <strong>${capText}</strong></span><span>&middot;</span><span>预算: <strong>4 MiB / 256 tools</strong></span>`
        : `<span>Transport: <strong>${st.transport}</strong></span><span>&middot;</span><span>Revision: <strong>${st.proto}</strong></span><span>&middot;</span><span>Capabilities: <strong>${capText}</strong></span><span>&middot;</span><span>Budget: <strong>4 MiB / 256 tools</strong></span>`;
    }
    syncGroup("[data-transport]", (b) => b.getAttribute("data-transport") === st.transport);
    syncGroup("[data-proto]", (b) => b.getAttribute("data-proto") === st.proto);
    syncGroup("[data-cap]", (b) => Boolean(st.caps[b.getAttribute("data-cap")]));
    syncGroup("[data-wire]", (b) => b.getAttribute("data-wire") === st.wire);
  }

  builder.querySelectorAll("[data-transport]").forEach((b) => b.addEventListener("click", () => { st.transport = b.getAttribute("data-transport"); renderBuilder(); }));
  builder.querySelectorAll("[data-proto]").forEach((b) => b.addEventListener("click", () => { st.proto = b.getAttribute("data-proto"); renderBuilder(); }));
  builder.querySelectorAll("[data-cap]").forEach((b) => b.addEventListener("click", () => { const k = b.getAttribute("data-cap"); st.caps[k] = !st.caps[k]; renderBuilder(); }));
  builder.querySelectorAll("[data-wire]").forEach((b) => b.addEventListener("click", () => { st.wire = b.getAttribute("data-wire"); renderBuilder(); }));
  const copyServerBtn = $("copyServerBtn");
  const copyRpcBtn = $("copyRpcBtn");
  if (copyServerBtn) copyServerBtn.addEventListener("click", () => copyText(buildServer(), copyServerBtn));
  if (copyRpcBtn) copyRpcBtn.addEventListener("click", () => copyText(buildWire(), copyRpcBtn));
  renderBuilder();
})();
