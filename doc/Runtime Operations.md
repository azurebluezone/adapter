# Runtime Operations

> এই ফাইল একটি build artifact। মূল সোর্স `src/runtime.ts`।
> এখানে লেখা সবকিছুর ভিত্তি হলো **আগেই বিদ্যমান** যন্ত্রাংশ; আমরা নতুন কিছু বানাই না, শুধু জোড়া দিই।

## ০. স্থাপত্যের মূল সূত্র

```text
      URL (OpenAI-compatible) ──┐
                                ├──► protocol probe (কথা বলে কি না?)
      URL (MCP JSON-RPC 2.0) ───┘              │
                                               ▼
                                  GENERATOR (TS/JS source)
                                               │
            ┌──────────────────────────────────┼──────────────────────────┐
            ▼                                  ▼                          ▼
   .opencode/agents/*.md            .zombiecoder/*.md             opencode.json
        (frontmatter সহ)          (SSOT / syllabus / memory)   (provider + mcp)
            │
            ▼
   runtime (OpenCode-এর নিজের surface):
   ctx.location · ctx.storage · ctx.skill · ctx.rpc · ctx.tool · ctx.agent · ctx.mcp
```

তিনটি সিদ্ধান্ত, যা অনড়:

| # | সিদ্ধান্ত | কারণ |
|---|---|---|
| ১ | **আলাদা কোনো সার্ভার নেই** | প্লাগইনের ভেতরেই `ctx.rpc`, `ctx.tool`, `ctx.storage`, `ctx.skill` আছে। দ্বিতীয় সার্ভার = দ্বিতীয় state, দ্বিতীয় failure mode |
| ২ | **সার্ভারের নাম নয়, শুধু URL** | URL OpenAI-compatible বা MCP জবাব দিতে পারলে নেব; না পারলে OpenCode-এর ডিফল্ট চলবে |
| ৩ | **markdown কখনো সোর্স নয়** | সোর্স TS; markdown আউটপুট, সঠিক লোকেশনে generator নিজে লিখবে |

## ১. দুই প্রোটোকল প্রোব (URL-driven)

### OpenAI-compatible

| ধাপ | অনুরোধ | কী দেখে সিদ্ধান্ত |
|---|---|---|
| ১ | `GET {url}/models` | মডেল তালিকা ফেরত এলেই প্রোভাইডার হিসেবে গ্রহণ (এখন এটিই একমাত্র প্রোব) |
| ২ | `POST {url}/chat/completions` | এখনো চালানো হয় না — `NOT_TESTED`; ভবিষ্যতের chat probe |
| ৩ | forced tool call | এখনো চালানো হয় না — `capabilities.tools` অনুমান করা হয় না |

> **Native tool call শর্ত:** gateway/model OpenAI-র `tool_calls` না দিলে OpenCode text-embedded JSON tool call execute করে না। Installer `capabilities.tools` true অনুমান করে, তাই tool execution আলাদা probe না হওয়া পর্যন্ত `NOT_TESTED`।

### MCP (JSON-RPC 2.0)

| ধাপ | method |
|---|---|
| ১ | `initialize` |
| ২ | `notifications/initialized` |
| ৩ | `tools/list` |
| ৪ | `tools/call` |

modern (`2025-03-26`) ও legacy (`2024-11-05`) — দুই protocol era-তেই `initialize` probe হয়। `tools/list` পর্যন্ত read-only; `tools/call` শুধু ব্যবহারকারী/এজেন্ট নির্দিষ্ট tool দিলে, কারণ tool-এর side effect থাকতে পারে। ফলাফল install root-এর `zombiecoder/mcp.json`-এ (default `~/.config/opencode`, `--config-dir` হলে সেই root); প্রকল্পে আলাদা mcp ফাইল তৈরি হয় না। ব্যর্থ হলে `NOT_CONFIGURED`/`NOT_TESTED`, কখনো "সফল" নয়।

## ২. ছয়টি লুপ

| # | Trigger | বিদ্যমান যন্ত্রাংশ | আমাদের জোড়া | আউটপুট |
|---|---|---|---|---|
| ১ | ডিরেক্টরি খোলা / বদল | `ctx.location` (built-in), `location-watcher` | working root নিশ্চিত করা | `.zombiecoder/` |
| ২ | ফাইল বদল (debounce ~২ সে.) | `config.watcher`, `glob`/`grep`/`read_file` | স্ক্যান → SSOT রিরাইট | `SSOT.md` |
| ৩ | অজানা প্রজেক্ট | `read_ssot`, `list_directory`, logs | footprint → syllabus append | `syllabus.md` |
| ৪ | প্রতিটি টার্ন | `session_message`, `event`, `ctx.storage` | context assembler → slice | prompt প্রসঙ্গ |
| ৫ | প্রয়োজন হলে | `ctx.skill` (`add`/`remove`/`reload`) | workstation ⇄ project দুই স্তর | skill install |
| ৬ | মডেল কল | `provider`, `catalog` | fallback resolver | resolved model |

## ৩. Model Fallback Resolver

```text
১) মূল এজেন্ট (UI-তে নির্বাচিত যে agent session চালাচ্ছে) কোনো model pin পায় না; UI-selected/OpenCode default model অক্ষত থাকে
২) কোনো shipped provider নেই; মালিক `--provider-url` / `ZOMBIECODER_PROVIDER_URL` দিলে এবং তার baseURL live probe-এ সাড়া দিলে: <provider-id>/<model-id>
   (`--provider-id` / `ZOMBIECODER_PROVIDER_ID` না দিলে installer URL host থেকে id বানায়)
৩) URL না থাকলে: OpenCode catalog → সক্রিয় cost[0].input == 0 && output == 0
৪) মূল এজেন্ট বাদে প্রতিটি subagent একটি distinct model পায় — deterministic stable hash অনুযায়ী; pool শেষ হলে wrap-around, আর ref না থাকলে কোনো pin নয়
৫) catalog/default ref না থাকলে model pin নয়; session-এর model selection বহাল থাকে
৬) ফলাফল cache: install root-এর `zombiecoder/models.json` (default `~/.config/opencode`, `--config-dir` হলে সেই root); প্রকল্পে কোনো models/config ফাইল auto-create হয় না।
```

ডিফল্ট deterministic — random হলে একই agent প্রতিবার ভিন্ন মডেলে চলে এবং "কেন এই উত্তর এল" ফেরানো যায় না।
তবে মালিক চাইলে config-এ `"modelStrategy": "random"` দিয়ে random mapping চালু করতে পারেন।

> Global install-এ runtime plan live provider বা configured-provider outage-এর নতুন প্রমাণ হিসেবে global agent assignment update করে। project শুধু নিজের config-এ provider disable করলে (`customProviderUrl: ""`) global assignment downgrade হয় না।

## ৪. প্লাগইন surface — যা নতুন সার্ভার বানানো ঠেকায়

| ক্ষমতা | ব্যবহার |
|---|---|
| `ctx.location` | বর্তমান ডিরেক্টরি — built-in, watcher লাগে না |
| `ctx.storage` (`get`/`set`/`remove`/`scan`) | memory ও state (DB-backed) |
| `ctx.session.hook` (`context`/`compaction`) | প্রতি context sync-এ visible user/assistant dialogue project-local JSONL archive-এ; RAM-এ newest 10, `reasoning`/`thinking` বাদ, message id দিয়ে idempotent |
| `ctx.event.subscribe` + `ctx.session.context` | `session.idle` হলে snapshot archive-এর চেষ্টা; একটি probe-এ (V2.1.3) এই event observed হয়নি, তাই এটি একমাত্র ভরসা নয় (version baseline: docs/OPENCODE-VERSION.md) |
| `ctx.tool.hook` | একই session/agent-এ পরপর ৩টি tool execution error হলে একই agent-এর failure counter; কোনো agent switch বা delegation নেই |
| `synthetic` + `prompt` | response gate, goal_contract FAIL বা docs consistency FAIL-এ failure record + status message + একই agent-এর queued retry; ৩টি failure হলে breaker খুলে actionable unresolved message |
| `ctx.skill` (`list`/`add`/`reload`) | workstation-tier skill register; project-tier `.opencode/skills/` OpenCode নিজেই পড়ে |
| `ctx.rpc.register` | প্লাগইনের নিজের endpoint — "ছোট সার্ভার" এখানেই |
| `ctx.tool` (`transform`/`list`/`reload`) | প্লাগইনের নিজের টুল, `zombiecoder` namespace-এ |
| `ctx.agent` (`reload`) + `.opencode/agents/*.md` | agent-এর **ফাইলই** আসল door: frontmatter-এ model, body-তে shared rules |
| `ctx.mcp` / `opencode.json` `mcp.servers` | MCP server নিবন্ধন (শুধু probe-verified URL) |

## ৫. Install / Bootstrap

- প্লাগইন ফোল্ডার **যেকোনো লোকেশনে** থাকতে পারে — কোনো absolute path বা symlink নির্ভরতা নেই।
- `--config-dir <path>` দিলে সেই path-ই সম্পূর্ণ install root: `opencode.json`, `agents/`, `plugins/`, `zombiecoder/`, `node_modules/` একসাথে থাকে।
- `originUrl` (এনভায়রনমেন্ট `ZOMBIECODER_ORIGIN_URL`) সেট থাকলে runtime শুধু public `/gateway_url.json` পড়ে provider-এর base URL মেলায়। এই handshake কোনো API key, cookie বা browser session পাঠায় বা পড়ে না।
- OpenCode V2-এর global loader `~/.config/opencode` পড়ে (version baseline: docs/OPENCODE-VERSION.md); `--config-dir ~/.opencode` ব্যবহার করলে canonical ফাইল duplicate না করে ওই global path-এ symlink/pointer দিন।
- চালু হলে generator install root-এ `.opencode` তৈরি করে নেয়, তারপর ভিতরের ফাইলগুলো।
- install root না থাকলে: নিজে তৈরি → package manifest → dependency install → config → provider/MCP merge → agent md → `.zombiecoder`।
- বিদ্যমান ফাইল **কখনো নীরব overwrite নয়**: merge করে রাখা হয়, লেখা atomic (temp → rename), কোনো `.bak`/archive নয়।
- provider/mcp URL না মিললে কিছুই ভাঙে না — শুধু `NOT_CONFIGURED` লেখা থাকে, আর OpenCode-এর ডিফল্ট মডেল আমাদের agent/persona/meta নিয়ে কাজ চালিয়ে যায়।
- Active project-এর `.environment` থেকে `EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL`, `EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY` ও `EXTERNAL_MCP_URL` পড়া হয়; process environment একই key-তে অগ্রাধিকার পায়। Provider key OpenAI-compatible gateway-এর জন্য, MCP auth-এর জন্য নয়। ফাইলটি execute হয় না।
- Installer target `.environment` থেকে provider/MCP URL পড়ে, probe-verified MCP URL OpenCode config-এ register করে। Runtime project `.environment` থেকে MCP URL probe করে; project config-এ নিজে MCP server register করে না। URL ফাঁকা/অনুপস্থিত ও explicit strategy না থাকলে provider `free` fallback হয়।
- Project খুললে `.zombiecoder/`, SSOT, syllabus ও memory index তৈরি হয়; প্রতিটি context request-এ visible user/assistant dialogue project-local JSONL-এ append হয়, RAM-এ newest 10 থাকে, আর provider পায় current request ও bounded relevant context। `reasoning`/`thinking` বাদ যায়; `session.idle` snapshot best-effort backup মাত্র।
- Circuit breaker শুধু hook-এ ধরা failure (tool execution error, response-gate block, goal_contract FAIL) গণনা করে; semantic ভুল শনাক্ত করে না। কোনো agent/model handoff নেই — একই agent দায়িত্বে থাকে। Evidence gate evidence-এর কাঠামো যাচাই করে, দাবির সত্যতা স্বয়ংক্রিয়ভাবে প্রমাণ করে না।

## ৬. কেন এই ফাইল আগে ছিল না

আগের খসড়া `Agent Architecture.md` ছিল ৮৬২ লাইন, যার পুরো দ্বিতীয়ার্ধ ছিল প্রথমার্ধের হুবহু কপি (এক লাইন টাইপো ছাড়া),
আর ভেতরে মিশে ছিল অসম্পূর্ণ খসড়া ও চ্যাটের অবশিষ্টাংশ।
আসল রোগটা স্পষ্ট: **persona, ethics আর runtime spec এক ফাইলে মেশানো ছিল**। তাই এখন তিনটি আলাদা:

| ফাইল | এক লাইনে |
|---|---|
| `Identity Specification.md` | কে আমরা — DNA ও পরিচয় |
| `Agent Architecture.md` | কারা কাজ করে — রোল ও orchestration |
| `Persona & Ethics.md` | কীভাবে চলে — আচরণের নিয়ম |
| `Runtime Operations.md` | কী দিয়ে চলে — জোড়া দেওয়ার কারিগরি |
---

**ZombieCoder** — যেখানে কোড ও কথা বলে

- Generated by: `zombiecoder-docs-generator`
- Generated at: 2027-01-01T00:59:44.653Z
- Source of truth: `src/*.ts` (this markdown is a build artifact)
- Owner: Sahon Srabon (Developer Zone), Dhaka, Bangladesh
- License: Local Freedom, Non-Commercial
