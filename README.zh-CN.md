# mcp

[English](README.md) | **简体中文**

纯 Lin 实现的 **Model Context Protocol（MCP）** SDK：Sans-IO JSON-RPC 2.0 协议核、`McpServer`、`McpClient`、有界 stdio 分帧与 Streamable HTTP / SSE 适配器，调用工具前强制使用 `json-schema` 严格校验参数，并严格校验 HTTP `Origin`。要求 Lin `>=0.22.0`。

## 功能特性

- **Sans-IO 协议核**：严格 JSON 解析（拒绝重复键与尾随垃圾）、单条与批量 JSON-RPC 2.0 消息、notification 无 `id` 不回包、紧凑响应编码；解析前先按 `maxMessageBytes` 检查原始报文大小。
- **兼容 MCP `2025-03-26` 与 `2025-06-18`**：`initialize` 协商受支持版本（未知客户端版本回落至 `2025-06-18`），随后 `notifications/initialized` 将会话推进至 `Ready`。
- **完整方法集**：`initialize`、`notifications/initialized`、`ping`、`tools/list`、`tools/call`、`resources/list`、`resources/read`、`prompts/list`、`prompts/get`。
- **Schema 强校验工具**：`RegisterTool` 使用 `lin-community/json-schema` 编译每个 `inputSchema`。`tools/call` 在调用 handler 之前严格校验 `arguments`；不符合 schema 的输入返回 `-32602` 且 handler 永不执行。
- **硬预算（`McpLimits`）**：`maxMessageBytes = 4194304`（4 MiB）、`maxTools = 256`、`maxResources = 512`、`maxPrompts = 256`、`maxPendingRequests = 256`。
- **标准 JSON-RPC 错误码**：`-32700` Parse error、`-32600` Invalid Request、`-32601` Method not found、`-32602` Invalid params、`-32603` Internal error。默认隐藏内部 handler 细节与 panic 信息（`exposeInternalErrors = false`）；超限报文映射为 `-32600` 且错误数据 `kind = "LimitExceeded"`。
- **stdio 传输**：有界 `StdioFramer` 对行分隔 UTF-8 JSON 分帧（`LimitExceeded` / `InvalidUtf8` 帧按行恢复）。`ServeStdio` 仅向 stdout 输出协议响应，绝不打印调试日志；可执行入口位于 `examples/stdio_server.lin`（库 `src/` 中无 `pub fun Main()`）。
- **Streamable HTTP / SSE 适配器**（`@file:When(BuildTarget.HAS_NET)`）：提供框架无关的 `HttpAdapter.Handle` 与可直接挂载 `std.http.Server` 的 `HttpAdapter.HandleStd`，也可通过 `HttpRequest` / `HttpResponse` 挂载到 `grove.web`。支持 `POST` JSON 响应、`Accept: text/event-stream` SSE `message` 事件、纯 notification 请求返回 `202 Accepted`、`OPTIONS`，以及严格状态码（非法 Origin `403`、路径 `404`、方法 `405`、超限 `413`、Content-Type `415`）。
- **防 DNS rebinding**：任何携带 `Origin` 请求头的请求必须来自回环地址（`localhost`、`127.0.0.1`、`[::1]`，任意端口）或显式白名单（`HttpAdapterOptions.allowedOrigins`）。`Origin: null`、畸形 Origin 与外部 Origin 一律以 HTTP `403` 拒绝。
- **`McpClient`**：Sans-IO 请求/通知构造器（`InitializeRequest`、`InitializedNotification`、`PingRequest`、`ListToolsRequest`、`CallToolRequest`、`ListResourcesRequest`、`ReadResourceRequest`、`ListPromptsRequest`、`GetPromptRequest`）、按类型化 `id`（字符串/整数/null）关联响应、在途请求上限，并分别暴露服务端请求与通知。
- **并发安全**：服务端注册表、会话状态与客户端 pending 表在有线程目标上由 `McpLock`（无竞争原子 CAS 快路径 + `Mutex` / `Channel[Unit]` FIFO 移交，单线程目标自动降级为空操作）保护。`McpServer.HandleMessage` 可安全并发调用；`--race` 压测覆盖 4 协程 × 250 次全链路调用。
- **纯 Lin**：零 `unsafe`、无 FFI、不手写 `pure` 字段；仅依赖注册表包 `lin-community/json-schema >=0.1.0`（传递依赖 `lin-community/regex 0.1.1`）。`0.1.3` 已迁移至 `std.json.{Value, ParseConfig}`、清零 `WARN005`，并消除了 JSON-RPC 解析中的重复 `Map.Has` + `Get` 查找。

## 安装

```toml
[dependencies]
mcp = { pkg = "lin-community/mcp", version = "0.1.8" }
```

要求 Lin `>=0.22.0`。

本包清单声明的注册表依赖如下：

```toml
json_schema = { pkg = "lin-community/json-schema", version = ">=0.1.0" }
```

随后执行：

```bash
lin fetch .
```

```lin
import mcp
```

## 快速开始

### 内存服务端 + 客户端握手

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

### stdio 服务端入口

可执行入口放在库 `src/` 之外的 `examples/stdio_server.lin`：

```bash
lin run examples/stdio_server.lin
```

`ServeStdio(server)` 从 stdin 读取行分隔的 UTF-8 JSON，仅向 stdout 输出 JSON-RPC 响应。超长行返回有界 `-32600` 错误响应；非法 UTF-8 返回 `-32700`；两者均按行恢复以继续处理后续消息。

### Streamable HTTP / SSE 挂载

```lin
import mcp
import std.http

// 挂载到官方 std.http.Server：
let adapter = mcp.HttpAdapter.New() // 默认端点 "/mcp"，仅允许回环 Origin
let handler = (req: http.Request) => adapter.HandleStd(server, req)
// srv.Serve(handler)

// 也可选用 smart-http ^0.1.0 适配器（无限 keep-alive、有界请求体、RFC 9112 走私防御与鉴权头零化）：
let smartAdapter = mcp.SmartMcpHttpAdapter.New(server)
// var smartSrv = smartAdapter.ListenAndStart("127.0.0.1", 8080u16)
```

对于 `grove.web` 或其他框架，将请求复制到 `mcp.HttpRequest{ method; path; headers; body }`，调用 `adapter.Handle(server, req)`，再将 `status` / `headers` / `body` 写回响应。非回环浏览器 Origin 必须在 `HttpAdapterOptions.allowedOrigins` 中显式列出。

## 公开 API

- 错误与错误码：`McpError`、`McpErrorKind`、`JsonRpcCodeFor`、`DefaultErrorMessage`
- 预算与配置：`McpLimits`（`Default()`）、`ValidateLimits`、`ServerOptions`、`ClientOptions`、`Implementation`、`PROTOCOL_VERSION_2025_03_26`、`PROTOCOL_VERSION_2025_06_18`、`LATEST_PROTOCOL_VERSION`、`VERSION`
- JSON-RPC 编解码：`ParseDocument`、`ParseJsonRpcMessageValue`、`ParseJsonRpcId`、`ValidateMessageSize`、`EncodeRequest`、`EncodeNotification`、`EncodeResultResponse`、`EncodeErrorResponse`、`EncodeErrorWithData`、`EncodeBatchResponses`
- 数据类型：`JsonRpcId`、`JsonRpcError`（别名 `RpcError`）、`RpcMessage`、`RpcDocument`、`RpcResponse`、`RpcIncomingRequest`、`RpcNotification`、`ContentBlock`、`ToolResult`、`ToolDef`、`ToolHandler`、`ResourceDef`、`ResourceContent`、`ResourceHandler`、`PromptArgument`、`PromptDef`、`PromptMessage`、`PromptResult`、`PromptHandler`、`SessionState`、`ClientOutcome`
- 构造器：`NewTool(name, description, inputSchemaJson)`、`NewResource`、`NewPrompt`、`NewPromptArgument`、`ToolResult.Text`、`ToolResult.Error`、`ResourceContent.Text`、`PromptResult.UserText`、`ContentBlock.Text`
- 服务端：`McpServer.New(info, limits)`、`McpServer.NewWith(ServerOptions)`、`RegisterTool(spec, handler)`、`RegisterResource`、`RegisterPrompt`、`HandleMessage`、`HandleMessageChecked`、`Limits`、`ExposeInternalErrors`、`State`、`ToolCount`、`ResourceCount`、`PromptCount`
- 客户端：`McpClient.New()`、`McpClient.NewWith(ClientOptions)`、`Request`、`Notify`、`InitializeRequest`、`InitializedNotification`、`PingRequest`、`ListToolsRequest`、`CallToolRequest`、`ListResourcesRequest`、`ReadResourceRequest`、`ListPromptsRequest`、`GetPromptRequest`、`HandleMessage`、`PendingCount`、`ClearPending`、`PeekNextId`
- stdio（`HAS_PROCESS`）：`StdioFramer`（`New`、`NewWith`、`Feed`、`Flush`、`Reset`）、`StdioFrame`、`EncodeStdioMessage`、`ServeStdio`
- HTTP（`HAS_NET`）：`HttpRequest`、`HttpResponse`、`HttpAdapterOptions`、`HttpAdapter`（`New`、`NewWith`、`Options`、`Handle`、`HandleStd`）、`SmartMcpHttpAdapter`（`New`、`NewWith`、`WithServerConfig`、`ServeHttp`、`BuildServer`、`ListenAndStart`）、`ParseOriginHost`、`IsLoopbackOrigin`、`IsOriginAllowed`、`NormalizePath`、`FormatSseMessage`、`FormatSseBody`

## 方法与安全规则

| 方法 / 规则 | 行为 |
| :--- | :--- |
| `initialize` | 必须提供 `protocolVersion`；回显 `2025-03-26` / `2025-06-18`，否则返回最新 `2025-06-18`；重复 initialize 返回 `-32600` |
| `notifications/initialized` | 仅允许 notification；状态从 `InitReceived -> Ready`，不回包；作为 request 发送返回 `-32600` |
| `ping` | 初始化前后均可调用；返回 `{}` |
| `Ready` 之前的业务方法 | 在收到 `notifications/initialized` 之前，`tools/*`、`resources/*`、`prompts/*` 统一返回 `-32600` |
| `tools/call` | 未知工具返回 `-32602`；调用 handler 前使用编译后的 `inputSchema` 校验 `arguments`；校验失败返回 `-32602`；合法调用返回 `content` + `isError`（可选 `structuredContent`） |
| `resources/read` | 未知 URI 返回 `-32602`；返回 `contents: [{ uri, mimeType, text }]` |
| `prompts/get` | 未知 prompt / 缺失必填参数 / 非字符串参数返回 `-32602`；返回 `description` + 文本 `messages` |
| 未知方法 | 请求返回 `-32601`；notification 永不回包 |
| 非法 JSON / 重复键 / 尾随垃圾 | `-32700` Parse error，且 `id: null` |
| 超限原始报文 | `-32600` Invalid Request 且 `data.kind = "LimitExceeded"`；`HandleMessageChecked` 返回 `.Err(.LimitExceeded)` |
| handler 错误 / panic | `-32603` Internal error；除非 `exposeInternalErrors = true`，否则隐藏内部细节 |
| HTTP `Origin` | 缺失允许（兼容非浏览器客户端）；回环或白名单允许；其余一律 `403` |
| HTTP 请求体上限 | 超过 `maxMessageBytes` -> `413`，响应体携带 JSON-RPC `-32600` / `LimitExceeded` |

`McpLimits` 默认值：

| 上限 | 默认值 | 生效时机 |
| :--- | :---: | :--- |
| `maxMessageBytes` | `4194304`（4 MiB） | JSON 解析前、HTTP 请求体处理、stdio 分帧、客户端请求/通知编码前 |
| `maxTools` | `256` | `RegisterTool` 在编译 schema 之前 |
| `maxResources` | `512` | `RegisterResource` |
| `maxPrompts` | `256` | `RegisterPrompt` |
| `maxPendingRequests` | `256` | `McpClient.Request` 添加 pending 条目之前 |

## 源码布局

```text
src/
  errors.lin              # McpErrorKind / McpError / JSON-RPC 错误码映射
  limits.lin              # 协议版本、McpLimits、ServerOptions、ClientOptions
  lock.lin                # McpLock（无竞争原子 CAS + Mutex/Channel[Unit] FIFO 移交 / 单线程回退）
  util.lin                # ASCII / 请求头 / Origin 名称与字节切片字符串辅助函数
  types.lin               # JSON-RPC id / 消息、Tool / Resource / Prompt 类型与 handler
  jsonrpc.lin             # Sans-IO JSON-RPC 2.0 严格解析器、批量处理、编码器
  server.lin              # McpServer 状态、注册表、预算与 HandleMessage
  methods.lin             # initialize / ping / tools / resources / prompts 分发与 schema 门卫
  client.lin              # Sans-IO McpClient 构造器与响应关联
  stdio.lin               # 有界 StdioFramer、EncodeStdioMessage、ServeStdio (HAS_PROCESS)
  http.lin                # Streamable HTTP / SSE 适配器与 Origin 校验 (HAS_NET)
  mcp_test.lin            # 第 1 层：握手、完整流程、批量请求、客户端往返、编解码
  adversarial_test.lin    # 第 2 层：协议攻击、schema 拦截、预算、内部错误隐藏
  http_test.lin           # 第 2 层传输：Origin 403、SSE、状态码、HandleStd
  stdio_test.lin          # 第 2 层传输：分帧上限、CRLF、非法 UTF-8
  stress_test.lin         # 第 3 层：1,000 次 schema 校验调用 + 4 协程竞态测试
  mcp_bench_test.lin      # 第 4 层：使用 b.Keep 的 @Bench 基准测试
examples/
  stdio_server.lin        # 可运行 stdio 入口（src/ 中无 pub Main）
```

## 性能基线

使用官方 **Lin `0.22.0`**（`aarch64-macos`，`lin bench --opt speed --time 100ms --samples 3`，`mcp@0.1.8` + `json-schema@0.1.7` + `smart-http@0.2.4`）实测：

```bash
lin bench --opt speed --time 100ms --samples 3 .
```

| 基准用例 | 中位数 | 吞吐 | B/op | allocs/op |
| :--- | ---: | ---: | ---: | ---: |
| `BenchDispatchPing` | `3.1 us` | — | `1.2 KB` | `9` |
| `BenchToolCallWithSchemaCheck` | `7.2 us` | — | `2.9 KB` | `22` |
| `BenchToolsList64` | `5.2 us` | — | `13.6 KB` | `9` |
| `BenchJsonRpcRoundTrip` | `15.0 us` | `6.1 MB/s` | `7.0 KB` | `44` |
| `BenchSmartMcpHttpAdapterServeHttp` | `4.3 us` | — | `1.2 KB` | `10` |

**说明（如实测量，不跳过任何校验）**：每条调用路径均保留全部大小限制、严格 JSON 解析、会话门控、schema 校验与响应编码。`BenchToolCallWithSchemaCheck` 包含 JSON 解析、请求分发、已编译 `json-schema` 参数校验、handler 调用以及响应编码。`BenchToolsList64` 序列化 64 个工具描述（注册时已缓存预解析的 schema 值，因此 `tools/list` 不会重复解析 schema JSON）。每个基准在计时循环内轮转 8 组确定性请求样本，并通过 `b.Keep` 消费响应长度。

## 开发与测试

```bash
lin fetch .
lin fmt --check .
lin check --deny-warnings .
lin test --no-cache .
lin test --no-cache --race .
lin bench . --samples 5 --time 200ms
```

测试覆盖完整握手与方法调用流程、批量请求、notification 无回包、客户端/服务端往返、初始化前门控、畸形 JSON（重复键、尾随垃圾）、未知工具、恶意参数在 handler 前被拦截、超限报文、注册预算、内部错误/panic 隐藏、Origin 403 校验、SSE/HTTP 状态码、stdio 分帧上限/CRLF/UTF-8、1,000 次含 schema 校验的工具调用以及 4 协程 `--race` 压测。

## 已知限制

- **单服务端实例单会话**：不实现 `Mcp-Session-Id` 管理、服务端主动 SSE 推送流或 `GET` SSE 流（`GET` 返回 `405`）。Streamable HTTP 响应为单次 JSON 或每条响应消息一个 SSE 事件。
- **资源与提示以文本为主**：`resources/read` 输出文本内容块；`prompts/get` 输出带 `user`/`assistant` 角色的文本消息内容。未建模二进制/blob 资源以及图片、音频或嵌入式资源内容。
- **无订阅与变更通知**：未实现 `resources/subscribe`、`resources/templates/list`、`logging/*`、`sampling/*`、`roots/*`、`completion/*`；对外声明的能力固定为 `listChanged: false` / `subscribe: false`。
- **不绑定大模型厂商与 OAuth2 托管流**：本包仅负责传输与协议；认证与厂商 API 有意交由调用方复用其他库处理。
- **handler 执行期间持有服务端互斥锁**：handler 不得重入并发调用同一 `McpServer` 实例（重入会导致死锁）。请保持 handler 纯粹/快速，或委托给外部工作协程。
- **HTTP Origin 默认策略**：无 `Origin` 头的请求会被接受以兼容非浏览器客户端；`Origin: null` 与畸形 Origin 默认被拒绝（除非在白名单中显式加入 `"null"`）。TLS 终止、CORS 响应头以及 Host 头策略交由宿主服务器负责。
- **stdio 分帧**：消息按行分隔且不得包含原始 CR/LF；末尾未换行的行仅在 EOF/Flush 时处理。极小的 `maxMessageBytes` 值可能会将错误响应替换为固定的有界回退行。
- **JSON Schema 子集**：工具 `inputSchema` 校验继承 `lin-community/json-schema 0.1.0` 的 Draft 2020-12 子集限制（不支持远程 `$ref` 拉取、使用线性时间正则方言、除非 schema 自身注册否则仅支持本地 `$ref`）。
- **协议版本**：仅识别 `2025-03-26` 与 `2025-06-18`；其他请求版本协商至 `2025-06-18`。尽管 `2025-06-18` 规范移除了批量请求，按任务要求本包在两个版本下均支持 JSON-RPC 批量请求。
- **`--race` 共享 schema 说明**：竞态压测使用的 schema 不含正则 `pattern` 关键字，以规避旧版 Lin `0.20.2` 下共享正则在 `--race` 模式中的历史误报。

## 许可证

Apache-2.0
