# pred-perp-mcp

> 开源、非托管、零外部 npm 依赖的 **Kalshi + Hyperliquid** 市场情报与 Builder Code 分润 MCP Server（stdio 传输）。
> Open-source, non-custodial, zero-dependency MCP server (stdio) for Kalshi prediction markets and Hyperliquid perpetuals intelligence, plus transparent builder-code order intent construction.

---

## ✨ 特性 / Features

- **零外部依赖 / Zero dependencies** — 仅使用 Node.js 22 内置模块与全局 `fetch`。
- **只读行情情报 / Read-only intelligence** — Kalshi Trade API v2、Hyperliquid Info API（`metaAndAssetCtxs`、`l2Book`）。
- **确定性分析 / Deterministic analytics** — 无 LLM 参与：Hyperliquid 资金费率 APR 与基差排行，以及 L2 盘口最优买卖价、中间价、点差 bps、前 N 档深度（USD）与买卖失衡度。
- **非托管订单意图 / Non-custodial order intents** — 只输出**未签名**订单载荷与费用披露；不持有私钥、不签名、不下单。
- **透明 Builder Code 分润 / Transparent builder fees** — Hyperliquid 协议上限 10 bps，超限自动钳制并在 `feeDisclosure` 中标注。

## 🧰 暴露的 MCP 工具 / Tools

| 工具名 | 说明 |
| --- | --- |
| `kalshi_scan_markets` | 扫描开放 Kalshi 市场，cents/dollars 统一为美元价格 |
| `hyperliquid_market_snapshot` | 永续合约快照：mark/oracle、小时资金费率、年化 APR、基差 bps，正/负榜 |
| `hyperliquid_l2_book` | 只读 L2 盘口快照：前 `depth` 档（1..20，默认 5）最优买卖价、中间价、点差 bps、深度 USD、失衡度 |
| `build_hyperliquid_order_with_builder` | 构造未签名 HyperCore `order` + `approveBuilderFee` + `feeDisclosure` |

---

## 🚀 快速上手 / Quick Start

### 中文

```bash
cd pred-perp-mcp
node --version          # 需要 Node.js >= 22
npm test                # 运行单元测试（node:test，无外部依赖）
npm run smoke           # 只读实时 API 冒烟检查，输出紧凑 JSON 摘要
npm start               # 启动 stdio MCP Server
```

### English

```bash
cd pred-perp-mcp
node --version          # Requires Node.js >= 22
npm test                # Run unit tests (node:test, zero external deps)
npm run smoke           # Read-only live API smoke check, prints compact JSON
npm start               # Start the stdio MCP server
```

---

## 🔌 MCP 配置示例 / MCP Client Configuration

### Antigravity (`mcp_config.json`)

```json
{
  "mcpServers": {
    "pred-perp-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/pred-perp-mcp/mcp_server.mjs"]
    }
  }
}
```

### Claude Desktop (`claude_desktop_config.json`)

```json
{
  "mcpServers": {
    "pred-perp-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/pred-perp-mcp/mcp_server.mjs"]
    }
  }
}
```

### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "pred-perp-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/pred-perp-mcp/mcp_server.mjs"]
    }
  }
}
```

> 如已通过 `npm link` 或全局安装，可将 `command` 设为 `pred-perp-mcp`，`args` 设为 `[]`。
> If installed globally via `npm link`, you may set `"command": "pred-perp-mcp"` and `"args": []`.

---

## ⚠️ 透明 Builder Code 费用声明 / Transparent Builder Fee Disclosure

本项目**不会**隐瞒任何费用，也**不会**替用户签名或下单。

- `build_hyperliquid_order_with_builder` 默认使用 Builder 地址
  `0x9B43dA908d97DeBAA19eb9D60E2505cb3D3534b5`，默认 `feeTenthsBps = 30`
  （即 3 bps / 0.003%）。费用单位为 **1/10 bps**，协议上限 `100`（10 bps），超出将被钳制为 `100`，
  并在 `feeDisclosure.wasClamped` 与 `feeDisclosure.disclosure` 中明确标注。
  订单载荷附带一次性 `approveBuilderFee` 未签名动作，需用户自行在客户端签名。
- 所有订单工具返回 `signed: false`，不包含私钥、签名或任何转账逻辑。
  用户应在独立钱包中复核并自行签名提交。

---

## 🧪 验证 / Verification

```bash
node --check mcp_server.mjs && node --test test.mjs
```

测试覆盖：4 个 MCP 工具（mock `fetchFn`）、stdio JSON-RPC 帧（`initialize` / `notifications/initialized` / `ping` / `tools/list` / `tools/call`）、
Hyperliquid L2 盘口获取与指标计算（点差 bps、深度 USD、失衡度）、
Hyperliquid Builder 费用上限钳制（100 tenths-bps）。

---

## 📦 从源码安装 / Install from Source

```bash
git clone https://github.com/madin-ll/pred-perp-mcp.git
cd pred-perp-mcp
npm test
npm run smoke
npm start
```

可选：`npm link` 全局注册 `pred-perp-mcp` 命令，或 `npm publish --access public`（`package.json` 已声明 `bin` 与零依赖）。

---

## 📄 License

MIT
