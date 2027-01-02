# mcp

**English** | [简体中文](README.zh-CN.md)

Pure-Lin **Model Context Protocol (MCP)** SDK: a Sans-IO JSON-RPC 2.0 protocol core, `McpServer`, `McpClient`, bounded stdio framing, and a Streamable HTTP / SSE adapter with strict `json-schema` argument validation and Origin checks. Requires Lin `>=0.22.0`.

## Features

- **Sans-IO protocol core**: strict JSON parsing (duplicate keys and trailing garbage rejected), single and batch JSON-RPC 2.0 messages, notification no-reply semantics, and compact response encoding. Every input is checked against `maxMessageBytes` before parsing.
- **Compatible with MCP `2025-03-26` and `2025-06-18`**: `initialize` negotiates a supported revision (or falls back to `2025-06-18` for unknown client revisions), followed by `notifications/initialized` moving the session to `Ready`.
- **Full method set**: `initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `resources/list`, `resources/read`, `prompts/list`, `prompts/get`.
- **Schema-guarded tools**: `RegisterTool` compiles each `inputSchema` with `lin-community/json-schema`. `tools/call` validates `arguments` strictly before invoking the handler; schema-invalid input returns `-32602` and the handler never runs.
- **Hard budgets (`McpLimits`)**: `maxMessageBytes = 4194304` (4 MiB), `maxTools = 256`, `maxResources = 512`, `maxPrompts = 256`, `maxPendingRequests = 256`.
- **Standard JSON-RPC error codes**: `-32700` Parse error, `-32600` Invalid Request, `-32601` Method not found, `-32602` Invalid params, `-32603` Internal error. Internal handler details and panic messages are hidden by default (`exposeInternalErrors = false`). Oversize messages map to `-32600` with error data `kind = "LimitExceeded"`.
- **stdio transport**: newline-delimited UTF-8 JSON framed by a bounded `StdioFramer` (`LimitExceeded` / `InvalidUtf8` frames recover per line). `ServeStdio` writes only protocol responses to stdout, never debug logs; the runnable entry lives in `examples/stdio_server.lin` (no `pub fun Main()` in library `src/`).
- **Streamable HTTP / SSE adapter** (`@file:When(BuildTarget.HAS_NET)`): framework-neutral `HttpAdapter.Handle` plus `HttpAdapter.HandleStd` for direct mounting on `std.http.Server`; also mountable to `grove.web` via `HttpRequest` / `HttpResponse`. Supports `POST` JSON responses, `Accept: text/event-stream` SSE `message` events, `202 Accepted` for notification-only posts, `OPTIONS`, and strict status codes (`403` bad Origin, `404` path, `405` method, `413` oversize, `415` content type).
- **DNS-rebinding defense**: any request carrying an `Origin` header must be a loopback origin (`localhost`, `127.0.0.1`, `[::1]`, any port) or an explicitly whitelisted origin (`HttpAdapterOptions.allowedOrigins`). `Origin: null`, malformed origins, and external origins are rejected with HTTP `403`.
- **`McpClient`**: Sans-IO request/notification builders (`InitializeRequest`, `InitializedNotification`, `PingRequest`, `ListToolsRequest`, `CallToolRequest`, `ListResourcesRequest`, `ReadResourceRequest`, `ListPromptsRequest`, `GetPromptRequest`), response correlation by typed id (`string` / `integer` / `null`), pending-request cap, and separate surfacing of server requests/notifications.
- **Concurrency**: server registries, session state, and client pending maps are guarded by `McpLock` (lock-free uncontended atomic CAS with `Mutex` + `Channel[Unit]` FIFO handoff on threaded targets, no-op on single-threaded targets). `McpServer.HandleMessage` is safe for concurrent calls; the `--race` stress test runs 4 coroutines × 250 full-chain calls.
- **Pure Lin**: zero `unsafe`, no FFI, no hand-written `pure` field; registry-only dependencies `lin-community/json-schema >=0.1.0` (transitively `lin-community/regex 0.1.1`). In `0.1.3`, migrated to `std.json.{Value, ParseConfig}`, cleared `WARN005`, and eliminated duplicate `Map.Has` + `Get` lookups in JSON-RPC parsing.

## Installation

```toml
[dependencies]
mcp = { pkg = "lin-community/mcp", version = "0.1.8" }
```

Requires Lin `>=0.22.0`.

The package manifest declares the registry dependency as:

```toml
json_schema = { pkg = "lin-community/json-schema", version = ">=0.1.0" }
```

Then:

```bash
lin fetch .
```

```lin
import mcp
```

## Quick Start

### In-memory server + client handshake

```lin
import mcp
import std.json

fun AddHandler(args: json.Value) -> mcp.ToolResult ! mcp.McpError {
	let m = match args {
		.Obj(mm) => mm
		_ => return .Err(mcp.McpError.New(.InvalidParams, "arguments must be an object"))
	}
	let a = match m.Get("a") {
		.Some(.Int(n)) => n
		_ => 0
	}
	let b = match m.Get("b") {
		.Some(.Int(n)) => n
		_ => 0
	}
	.Ok(mcp.ToolResult.Text((a + b).ToString()))
}

pub fun Main() {
	let server = mcp.McpServer.New(mcp.Implementation{ name: "lin-mcp-server"; version: "0.1.0" }, mcp.McpLimits.Default())
	let schema = "{\"type\":\"object\",\"required\":[\"a\",\"b\"],\"properties\":{\"a\":{\"type\":\"integer\"},\"b\":{\"type\":\"integer\"}},\"additionalProperties\":false}"
	_ = server.RegisterTool(mcp.NewTool("add", "Add two integers", schema), AddHandler)

	let client = mcp.McpClient.New()
	let initReq = match client.InitializeRequest() {
		.Ok(s) => s
		.Err(_) => ""
	}
	let initReply = match server.HandleMessage(initReq) {
		.Some(s) => s
		.None => ""
	}
	_ = client.HandleMessage(initReply)
	let notif = match client.InitializedNotification() {
		.Ok(s) => s
		.Err(_) => ""
	}
	_ = server.HandleMessage(notif)

	let callReq = match client.CallToolRequest("add", json.Value.Obj(["a": json.Value.Int(2), "b": json.Value.Int(3)])) {
		.Ok(s) => s
		.Err(_) => ""
	}
	let callReply = match server.HandleMessage(callReq) {
		.Some(s) => s
		.None => ""
	}
	Println(callReply) // {"id":2,"result":{"isError":false,"content":[{"type":"text","text":"5"}]},"jsonrpc":"2.0"}
}
```

### stdio server entry

The executable entry is kept outside the library `src/` in `examples/stdio_server.lin`:

```bash
lin run examples/stdio_server.lin
```

`ServeStdio(server)` reads newline-delimited UTF-8 JSON from stdin and writes only JSON-RPC responses to stdout. Oversized lines produce a bounded `-32600` error response; invalid UTF-8 produces `-32700`; both recover for subsequent lines.

### Streamable HTTP / SSE mount

```lin
import mcp
import std.http

// Mount on the official std.http.Server:
let adapter = mcp.HttpAdapter.New() // endpoint "/mcp", loopback Origin policy
let handler = (req: http.Request) => adapter.HandleStd(server, req)
// srv.Serve(handler)

// Or opt in to smart-http ^0.1.0 (unlimited keep-alive, bounded body, RFC 9112 smuggling defense, auth header zeroization):
let smartAdapter = mcp.SmartMcpHttpAdapter.New(server)
// var smartSrv = smartAdapter.ListenAndStart("127.0.0.1", 8080u16)
```

For `grove.web` or any other framework, copy its request into `mcp.HttpRequest{ method; path; headers; body }`, call `adapter.Handle(server, req)`, and copy `status` / `headers` / `body` back. Non-loopback browser origins must be listed in `HttpAdapterOptions.allowedOrigins`.

## Public API

- Errors and codes: `McpError`, `McpErrorKind`, `JsonRpcCodeFor`, `DefaultErrorMessage`
- Limits and options: `McpLimits` (`Default()`), `ValidateLimits`, `ServerOptions`, `ClientOptions`, `Implementation`, `PROTOCOL_VERSION_2025_03_26`, `PROTOCOL_VERSION_2025_06_18`, `LATEST_PROTOCOL_VERSION`, `VERSION`
- JSON-RPC codec: `ParseDocument`, `ParseJsonRpcMessageValue`, `ParseJsonRpcId`, `ValidateMessageSize`, `EncodeRequest`, `EncodeNotification`, `EncodeResultResponse`, `EncodeErrorResponse`, `EncodeErrorWithData`, `EncodeBatchResponses`
- Data types: `JsonRpcId`, `JsonRpcError` (alias `RpcError`), `RpcMessage`, `RpcDocument`, `RpcResponse`, `RpcIncomingRequest`, `RpcNotification`, `ContentBlock`, `ToolResult`, `ToolDef`, `ToolHandler`, `ResourceDef`, `ResourceContent`, `ResourceHandler`, `PromptArgument`, `PromptDef`, `PromptMessage`, `PromptResult`, `PromptHandler`, `SessionState`, `ClientOutcome`
- Constructors: `NewTool(name, description, inputSchemaJson)`, `NewResource`, `NewPrompt`, `NewPromptArgument`, `ToolResult.Text`, `ToolResult.Error`, `ResourceContent.Text`, `PromptResult.UserText`, `ContentBlock.Text`
- Server: `McpServer.New(info, limits)`, `McpServer.NewWith(ServerOptions)`, `RegisterTool(spec, handler)`, `RegisterResource`, `RegisterPrompt`, `HandleMessage`, `HandleMessageChecked`, `Limits`, `ExposeInternalErrors`, `State`, `ToolCount`, `ResourceCount`, `PromptCount`
- Client: `McpClient.New()`, `McpClient.NewWith(ClientOptions)`, `Request`, `Notify`, `InitializeRequest`, `InitializedNotification`, `PingRequest`, `ListToolsRequest`, `CallToolRequest`, `ListResourcesRequest`, `ReadResourceRequest`, `ListPromptsRequest`, `GetPromptRequest`, `HandleMessage`, `PendingCount`, `ClearPending`, `PeekNextId`
- stdio (`HAS_PROCESS`): `StdioFramer` (`New`, `NewWith`, `Feed`, `Flush`, `Reset`), `StdioFrame`, `EncodeStdioMessage`, `ServeStdio`
- HTTP (`HAS_NET`): `HttpRequest`, `HttpResponse`, `HttpAdapterOptions`, `HttpAdapter` (`New`, `NewWith`, `Options`, `Handle`, `HandleStd`), `SmartMcpHttpAdapter` (`New`, `NewWith`, `WithServerConfig`, `ServeHttp`, `BuildServer`, `ListenAndStart`), `ParseOriginHost`, `IsLoopbackOrigin`, `IsOriginAllowed`, `NormalizePath`, `FormatSseMessage`, `FormatSseBody`

## Methods and Security Rules

| Method / rule | Behavior |
| :--- | :--- |
| `initialize` | Requires `protocolVersion`; echoes `2025-03-26` / `2025-06-18`, otherwise answers with latest `2025-06-18`. Duplicate initialize returns `-32600` |
| `notifications/initialized` | Notification only; moves `InitReceived -> Ready`; no reply. Sent as request returns `-32600` |
| `ping` | Allowed before and after initialize; returns `{}` |
| Business methods before `Ready` | `tools/*`, `resources/*`, `prompts/*` return `-32600` until `notifications/initialized` is received |
| `tools/call` | Unknown tool `-32602`; arguments validated by compiled `inputSchema` before handler; schema failure `-32602`; valid call returns `content` + `isError` (+ optional `structuredContent`) |
| `resources/read` | Unknown URI `-32602`; returns `contents: [{ uri, mimeType, text }]` |
| `prompts/get` | Unknown prompt / missing required argument / non-string argument `-32602`; returns `description` + text `messages` |
| Unknown method | `-32601` (requests); notifications never receive a reply |
| Bad JSON / duplicate keys / trailing garbage | `-32700` Parse error with `id: null` |
| Oversized raw message | `-32600` Invalid Request with `data.kind = "LimitExceeded"`; `HandleMessageChecked` returns `.Err(.LimitExceeded)` |
| Handler error / panic | `-32603` Internal error; details hidden unless `exposeInternalErrors = true` |
| HTTP `Origin` | Missing allowed (non-browser clients); loopback or whitelisted allowed; everything else `403` |
| HTTP body limits | Over `maxMessageBytes` -> `413` with JSON-RPC `-32600` / `LimitExceeded` |

`McpLimits` defaults:

| Limit | Default | Enforced when |
| :--- | :---: | :--- |
| `maxMessageBytes` | `4194304` (4 MiB) | Before JSON parse, HTTP body handling, stdio framing, client request/notification encoding |
| `maxTools` | `256` | `RegisterTool` before schema compile |
| `maxResources` | `512` | `RegisterResource` |
| `maxPrompts` | `256` | `RegisterPrompt` |
| `maxPendingRequests` | `256` | `McpClient.Request` before adding a pending entry |

## Source Layout

```text
src/
  errors.lin              # McpErrorKind / McpError / JSON-RPC code mapping
  limits.lin              # protocol versions, McpLimits, ServerOptions, ClientOptions
  lock.lin                # McpLock (atomic CAS + Mutex/Channel[Unit] FIFO handoff; single-threaded fallback)
  util.lin                # ASCII/header/origin-name helpers, byte-slice string helpers
  types.lin               # JSON-RPC ids/messages, Tool/Resource/Prompt types and handlers
  jsonrpc.lin             # Sans-IO JSON-RPC 2.0 strict parser, batch handling, encoder
  server.lin              # McpServer state, registries, budgets, HandleMessage
  methods.lin             # initialize/ping/tools/resources/prompts dispatch + schema guard
  client.lin              # Sans-IO McpClient builders and response correlation
  stdio.lin               # bounded StdioFramer, EncodeStdioMessage, ServeStdio (HAS_PROCESS)
  http.lin                # Streamable HTTP / SSE adapter and Origin validation (HAS_NET)
  mcp_test.lin            # Layer 1: handshake, full flow, batch, client round trip, codec
  adversarial_test.lin    # Layer 2: protocol attacks, schema guard, budgets, error hiding
  http_test.lin           # Layer 2 transport: Origin 403, SSE, status codes, HandleStd
  stdio_test.lin          # Layer 2 transport: framing limits, CRLF, invalid UTF-8
  stress_test.lin         # Layer 3: 1,000 schema-checked calls + 4-coroutine race test
  mcp_bench_test.lin      # Layer 4: @Bench with b.Keep
examples/
  stdio_server.lin        # runnable stdio entry (no pub Main in src/)
```

## Performance Baselines

Measured on official **Lin `0.22.0`** (`aarch64-macos`, `lin bench --opt speed --time 100ms --samples 3`, `mcp@0.1.8` with `json-schema@0.1.7` + `smart-http@0.2.4`):

```bash
lin bench --opt speed --time 100ms --samples 3 .
```

| Benchmark | Median | Throughput | B/op | allocs/op |
| :--- | ---: | ---: | ---: | ---: |
| `BenchDispatchPing` | `3.1 us` | — | `1.2 KB` | `9` |
| `BenchToolCallWithSchemaCheck` | `7.2 us` | — | `2.9 KB` | `22` |
| `BenchToolsList64` | `5.2 us` | — | `13.6 KB` | `9` |
| `BenchJsonRpcRoundTrip` | `15.0 us` | `6.1 MB/s` | `7.0 KB` | `44` |
| `BenchSmartMcpHttpAdapterServeHttp` | `4.3 us` | — | `1.2 KB` | `10` |

**Notes (honest measurements, no checks skipped)**: every call path keeps all size limits, strict JSON parsing, session gating, schema validation, and response encoding enabled. `BenchToolCallWithSchemaCheck` includes JSON parsing, request dispatch, compiled `json-schema` validation of arguments, handler invocation, and response encoding. `BenchToolsList64` serializes 64 tool descriptors (pre-parsed schema values are stored at registration so `tools/list` does not reparse schema JSON). Each benchmark rotates 8 deterministic request samples inside the timed loop and consumes response lengths through `b.Keep`.

## Development

```bash
lin fetch .
lin fmt --check .
lin check --deny-warnings .
lin test --no-cache .
lin test --no-cache --race .
lin bench . --samples 5 --time 200ms
```

Tests cover the complete handshake and method flow, batch requests, notification no-reply, client/server round trips, pre-initialize gating, malformed JSON (duplicate keys, trailing garbage), unknown tools, malicious arguments blocked before handlers, oversize messages, registration budgets, internal error/panic hiding, Origin 403 checks, SSE/HTTP statuses, stdio framing limits/CRLF/UTF-8, 1,000 schema-validated tool calls, and a 4-coroutine `--race` stress run.

## Known Limitations

- **Single-session per server instance**: no `Mcp-Session-Id` management, server-initiated SSE push streams, or `GET` SSE stream; `GET` returns `405`. Streamable HTTP replies are single-shot JSON or one SSE event per response message.
- **Resources and prompts are text-oriented**: `resources/read` emits text content blocks; `prompts/get` emits text message content with `user`/`assistant` roles. Binary/blob resources and image/audio/embedded-resource content are not modeled.
- **No subscriptions or change notifications**: `resources/subscribe`, `resources/templates/list`, `logging/*`, `sampling/*`, `roots/*`, `completion/*` are not implemented; advertised capabilities report `listChanged: false` / `subscribe: false`.
- **No LLM vendor binding or OAuth2 hosting**: this package is transport/protocol only; authentication and vendor APIs are intentionally delegated to caller libraries.
- **Handler execution holds the server mutex**: handlers must not call back into the same `McpServer` instance concurrently (re-entrant calls would deadlock). Keep handlers pure/fast or delegate to external workers.
- **HTTP Origin defaults**: requests without an `Origin` header are accepted for non-browser clients; `Origin: null` and malformed origins are rejected unless explicitly whitelisted as `"null"`. TLS termination, CORS headers, and Host-header policy are left to the hosting server.
- **stdio framing**: messages are line-delimited and must not contain raw CR/LF; a trailing unterminated line is only processed on EOF/Flush. Very small `maxMessageBytes` values may replace an error response with a fixed bounded fallback line.
- **JSON Schema subset**: tool `inputSchema` validation inherits `lin-community/json-schema 0.1.0` Draft 2020-12 subset limitations (no remote `$ref` fetching, linear-time regex dialect, local `$ref` only unless registered by the schema itself).
- **Protocol revisions**: only `2025-03-26` and `2025-06-18` are recognized; other requested versions negotiate to `2025-06-18`. JSON-RPC batch requests are supported for both revisions per task requirements even though `2025-06-18` removed batching.
- **`--race` shared schema note**: the race stress test uses a schema without regex `pattern` keywords to avoid a historical shared-regex `--race` false positive on older Lin `0.20.2` builds.

## License

Apache-2.0
