# ZombieCoder Autonomous Plugin

**OpenCode-এর জন্য local-first এজেন্ট প্যাক**

**Owner:** Sahon Srabon (Developer Zone), Dhaka, Bangladesh<br>
**License:** Local Freedom, Non-Commercial (see §18)

[![OpenCode](https://img.shields.io/badge/OpenCode-V2-111111)](https://opencode.ai)
[![Node](https://img.shields.io/badge/Node-22.6%2B-339933)](https://nodejs.org)

---

## ১. পরিচিতি

ZombieCoder একটি স্বয়ংসম্পূর্ণ OpenCode এজেন্ট প্যাক। এটি একবার ইনস্টল করে
একাধিক প্রজেক্টে ব্যবহার করা যায়। প্রতিটি প্রজেক্টে এটি শুধু প্রয়োজনীয়
runtime state তৈরি করে; প্রজেক্টের ভিতরে আলাদা `.opencode` install তৈরি করে না।

প্রধান বৈশিষ্ট্য:

- ১০টি এজেন্ট, প্রত্যেকটি `mode: all`; dropdown-এ নির্বাচিত agent-ই primary,
  আর সে অনুমোদিত bounded subagent ব্যবহার করতে পারে।
- UI-তে নির্বাচিত model-ই মূল এজেন্ট চালায়; default-এ `agentModelPins: true`
  হলে install-time catalog mapping অনুযায়ী subagent আলাদা model পায়, মূল
  এজেন্ট unpinned থাকে। `agentModelPins: false` দিলে সবাই session-এর model
  inherit করে — কোনো hardcoded model ref নেই।
- OpenAI-compatible provider-এর `/v1/models` থেকে মডেল তালিকা নেওয়া হয়।
- Provider URL অনুপস্থিত হলে OpenCode-এর সক্রিয় free/default model মূল এজেন্টের
  জন্য থাকে, আর বাকি free models subagent-গুলোতে ভাগ হয়; valid model ref না
  থাকলে কোনো pin লেখা হয় না এবং session model-ই থাকে।
- প্রতিটি প্রজেক্টের জন্য `.zombiecoder/SSOT.md`, `syllabus.md`, memory ও
  audit state তৈরি হয়।
- ছয়টি bundled MCP (`cdp`, `code-intel`, `image-brand`, `pdf-reader`, `public-api`, `video-forge`) default-এ register হয়;
  `--no-local-mcp` দিয়ে বন্ধ করা যায়। External `--mcp-url` আলাদা server হিসেবে যোগ হয়।
- Origin handshake (URL-only): trusted origin থেকে শুধু base URL sync করা যায়;
  API key, cookie বা browser session transfer হয় না।
- API key, provider URL, provider ID, model strategy ও baseline model
  configuration/environment/flags দিয়ে পরিবর্তন করা যায়।

> এই ডকুমেন্ট GitHub Markdown-এর জন্য লেখা। বাংলা অংশে standard Unicode
> Bengali ব্যবহৃত হয়েছে; code, command, path, API নাম ও identifier ইংরেজিতে
> রাখা হয়েছে।

### ১.১ একটি ছোট্ট গল্প — বরিশালের চায়ের দোকান

বরিশালের এক চায়ের দোকানে একজন নতুন শিক্ষানবিশ এসেছে। দোকানদার তাকে প্রথম দিনই
সব কাজ একসাথে দেয়নি। দিয়েছে তিনটি জিনিস: একটি **খাতা** যেখানে দোকানের সব
সত্যি লেখা (কোন চায়ে কী, দাম কত, কোনটা শেষ), একটি **ডায়েরি** যেখানে প্রতিদিনের
শেখা জমা হয়, আর একটি **ট্রে** যেখানে শুধু আজকের কাজের কাগজপত্র থাকে।

শিক্ষানবিশ যখনই কিছু বলতে চায়, দোকানদার জিজ্ঞেস করে: "কাগজে দেখেছ? না দেখে
বললে ওটা অনুমান।" তাই সে আগে খাতা খোলে, তারপর ট্রে-র দরকারি কাগজ পড়ে, তারপর
একটা কাজ করে, শেষে ডায়েরিতে শেখাটা লিখে রাখে। ভুল হলে দোকানদার রাগ করে না;
বলে, "ভুলটা দেখাও, তারপর ঠিক করো।"

দোকানে দুজন কর্মী: একজন বড়, একজন ছোট। ছোটজন সবকিছু জানে না, তাই তার হাতের
পাশে **রেসিপি কার্ড** রাখা হয় — Laravel, Node, Next, Python, FastAPI, cPanel,
server, resource optimization, first-principles আর evidence-before-confidence।
ছোটজন কার্ড দেখে ধাপে ধাপে কাজ করে; বড়জন দ্রুত কাজ করে। কেউ অবহেলিত নয়, কারণ
প্রত্যেকের কাজের শেষে একই প্রশ্ন: "প্রমাণ কোথায়?"

ZombieCoder ঠিক এই দোকানের মতো। `SSOT.md` হলো খাতা, `syllabus.md` হলো ডায়েরি,
compact context pack হলো ট্রে, `response_gate` হলো সেই দোকানদার যে প্রমাণ ছাড়া
"হয়ে গেছে" বলতে দেয় না, আর `docs/skills` হলো রেসিপি কার্ড। ছোট মডেল ধীরে
চলতে পারে, কিন্তু স্কিল আর টুল তাকে ছোট ছোট ধাপে কাজ করতে সাহায্য করে। বড়
মডেল দ্রুত চলতে পারে, কিন্তু প্রমাণ ছাড়া সে-ও "পাস" বলতে পারে না।

---

## ২. আর্কিটেকচার

```text
┌──────────────────────────────────────────────────────────────────────┐
│ Install root                                                         │
│                                                                      │
│  opencode.json       provider, models, agents, permissions, MCP      │
│  agents/*.md          ১০টি agent persona                             │
│  plugins/             ZombieCoder runtime                            │
│  zombiecoder/         config.json, models.json, mcp.json             │
│  node_modules/        runtime dependencies                           │
└───────────────────────────────┬──────────────────────────────────────┘
                                │
                                │ OpenCode global loader
                                ▼
┌──────────────────────────────────────────────────────────────────────┐
│ OpenCode                                                             │
│  ├── ১০টি primary agent                                              │
│  ├── zombiecoder.* tools                                             │
│  └── প্রতি প্রজেক্টে plugin setup                                    │
└───────────────────────────────┬──────────────────────────────────────┘
                                │
        ┌───────────────────────┼────────────────────────┐
        ▼                       ▼                        ▼
  project-a/.zombiecoder  project-b/.zombiecoder  project-c/.zombiecoder
  ├── SSOT.md              ├── SSOT.md              ├── SSOT.md
  ├── syllabus.md          ├── syllabus.md          ├── syllabus.md
  ├── memory/              ├── memory/              ├── memory/
  ├── .state/              ├── .state/              ├── .state/
  └── skills/ (core+detected) └── skills/ (core+detected) └── skills/ (core+detected)
```

### ২.১ দুই স্তরের state

| স্তর | অবস্থান | উদ্দেশ্য |
|---|---|---|
| Install state | `~/.opencode` অথবা `~/.config/opencode` | Provider, agent, plugin, model plan |
| Project state | `<project>/.zombiecoder` | SSOT, syllabus, memory, audit |

Install state একবার তৈরি হয়। Project state প্রথমবার প্রজেক্ট খোলার সময়
plugin নিজে তৈরি করে।

### ২.২ Model routing

1. Provider-এর নিজের base URL-এ `GET /v1/models` probe করা হয়।
2. Probe সফল হলে `/v1/models`-এর **live** model IDs দিয়েই provider config
   তৈরি হয়; আগের install-এর stale model (যেমন retired `Qwen` entry) বাদ পড়ে।
3. শুধু model list থাকলেই provider ব্যবহারযোগ্য ধরা হয় না। installer
   `/v1/chat/completions`-এ একটি ছোট chat probe এবং (ডিফল্ট) একটি tool-call
   probe চালায়।
4. Chat fail, tool fail, অথবা prompt processing খুব ধীর (<20 tok/s) হলে
   provider config-এ থাকলেও মূল এজেন্ট UI-selected model-এই থাকে; subagent-গুলো
   OpenCode-এর free catalog থেকে এক-একটি আলাদা model পায়। `--allow-slow` দিয়ে
   slow model জোর করে রাখা যায়।
5. Provider URL অনুপস্থিত বা provider unreachable হলে মূল এজেন্টের জন্য
   OpenCode default/UI model অগ্রাধিকার পায়, আর বাকি catalog refs subagent-এ
   deterministic ভাবে ভাগ হয়; ref না থাকলে কোনো agent pin লেখা হয় না।
6. Project ও global install—দুই ক্ষেত্রেই runtime plan মূল এজেন্টকে unpinned
   রাখে এবং বাকি agent-দের distinct model-এ sync করে; মূল এজেন্টের পুরোনো pin
   বাদ যায়, subagent pin নতুন plan অনুযায়ী লেখা হয়।

### ২.৩ 100C runtime template

Runtime template-এর scanner, model mapper, TLS verifier ও evidence gate এখন
রিপোজিটরিতে আছে:

- `model.mjs` — runtime model probe, deterministic agent mapping ও free fallback
- `tools/hulia_100c.py` — read-only file/client/network scan
- `tools/tls_verify.py` — OpenSSL TLS verification ও optional `nginx -t`
- `tools/evidence_gate.py` — প্রমাণ ছাড়া response `PASS` করে না; `--kind claim`
  দিয়ে `claim` + verified `evidence[]` ছাড়া factual claim-ও `FAIL` করে
- `tools/render_nginx.py` + `tls/nginx.conf.template` — reusable Nginx TLS template
- `doc/*.js` — runtime-readable identity, ethics ও runtime operations

Plugin-এ `evidence_gate` tool wired আছে। এটি installed Python gate-কে call করে;
`FAIL`/`SKIP` হলে agent-কে দাবি `UNVERIFIED` বলে থামতে হবে। Gate structure ও
evidence presence যাচাই করে, বাস্তব সত্য নিজে প্রমাণ করে না।

### Context pack, UI status ও hard response gate

- **Compact context pack** — প্রতিটি model call-এ provider পুরো repo বা পুরো
  history পায় না। Plugin `SSOT.md` + `syllabus.md` + recent memory মিলিয়ে একটি
  bounded pack inject করে (`src/zombie/context.ts`)।
- **Project onboarding excerpt** — syllabus-এ `onboarding:<hash>` marker থাকলে
  pack প্রতি turn-এ তার compact record দেখায়: project kind/version, root,
  files/bytes, languages, top level, docs, tests, logs (বা `no .log files found`)
  এবং evidence-backed gaps। Onboarding lesson সবসময় newest নয়, তাই শুধু newest
  lesson দেখালে সেটি হারিয়ে যেত; এখন marker-যুক্ত সর্বশেষ onboarding আলাদা
  block হিসেবে থাকে আর newest lesson-ও থাকে। Marker না থাকলে pack স্পষ্ট করে
  বলে agent-কে আগে `Project brief` lesson লিখতে হবে।
- **Context status** — bounded context pack-এই current request, project SSOT,
  request-relevant syllabus lesson, focus files ও newest 10 message-এর summary থাকে।
  `context_status` শুধু তখনই দরকার, যখন ওই pack-এর চেয়ে বেশি detail লাগে; প্রতিটি
  কাজের আগে আলাদা status call বাধ্যতামূলক নয়।
- **Hard response gate** — `http.response` hook primary answer যাচাই করে।
  `path:line`, test output বা exit code ছাড়া completed/successful claim পেলে
  উত্তর `UNVERIFIED` message দিয়ে replace করা হয় (`src/zombie/responseGate.ts`)।
  message-এ কী সমস্যা, এজেন্ট থামানো হয়েছে, আর user এখন কী করতে পারেন
  (প্রমাণ দিন / ব্যাখ্যা চান / নতুন নির্দেশ) স্পষ্ট থাকে। replacement terminal
  (`finish_reason: stop`)। শুধু **final answer** গেট হয়: যে turn-এ model
  tool/function call দেয় সেটি intermediate ধরে হুবহু pass through করা হয়, নইলে
  gate `finish_reason` কে `stop` করে tool chain মাঝপথে ভেঙে দিত। প্রমাণও
  structural: `path:line`-এর file ও line দুটোই থাকতে হয় (line count ছাড়িয়ে গেলে
  গ্রহণ নয়), টেস্ট output-এ count থাকতে হয় (`78/78 pass`, `tests 81`,
  `exit code 0`); একা `line 177`, `5/10` বা path-মাত্র (`src/plugin.ts`) প্রমাণ নয়।
  এজেন্ট নিজে থেকে প্রমাণ ছাড়া এগোয় না। Gate structural; সে factual truth
  প্রমাণ করে না, আর unsupported provider protocol `NOT_TESTED` হিসেবে audit-এ
  থাকে। Disable করতে config-এ `"responseGate": false` দিন।
- **Per-agent route controller** — প্রতিটি roster agent-এর নিজস্ব TS controller
  (`src/agents/<id>.ts`) persona, tool allowlist, footprint policy আর prompt
  ধরে রাখে। কোনো profile-এ model নেই: ছোট/বড়/ফ্রি যেকোনো model শুধু runner,
  identity নয়। Response parameterized route-এ চলে —
  `zc/<agent>/<taskKind>/<phase>`; task kind `trivial|readonly|substantive`,
  phase `intake → footprint → investigate → propose → contract → work → verify → respond`।
  Illegal phase jump এবং contract-হীন substantive release route-level-এ
  অসম্ভব; `goal_contract` PASS না হলে উত্তর release হয় না
  (`src/agents/route.ts`, `src/agents/runtime.ts`)। Fresh syllabus হলে
  `project_onboarding` শেষ না হওয়া পর্যন্ত run `footprint`-এ থাকে; footprint
  owner Halim। পুরো behavior বন্ধ করতে config-এ `"strictAgentWorkflow": false`।
- **Circuit breaker** — গেট আটকালে উত্তরটি শুধু replace হয়ে থেমে যায় না:
  failure-এর কারণ ও context (`agent/breaker/<sessionID>`) storage-এ লেখা হয়, user
  UI-তে synthetic status message যায়, এবং **একই agent** একটি queued prompt দিয়ে
  প্রমাণসহ আবার চেষ্টা করে (`src/zombie/circuitBreaker.ts`)। কোনো `switchAgent`
  বা model switch নেই — failure-এর দায়িত্ব **একই agent**-এর। আলাদা কাজ ভাগ
  করার জন্য chair (`zombiecoder`) আর architect (`manu`) ইচ্ছাকৃতভাবে সর্বোচ্চ ৪ জন
  roster specialist parallel-এ launch করতে পারে; specialist নিজে আর কাউকে
  launch করে না, আর final দায়িত্ব launcher-এর।
  `goal_contract` close FAIL, contract rewrite block, response-gate block আর
  documentation consistency fail একই session counter-এ যায়। ৩টি failure হলে
  breaker খুলে user-কে স্পষ্ট unresolved message দেয় — শেষ কারণ কী, কী কী চেষ্টা
  হয়েছে, আর এখন কী করা যায় (প্রমাণ দিন / কাজ ছোট করুন / নতুন নির্দেশ / gate বন্ধ
  করে diagnosis)।
- **Persona lock + hardened contract** — প্রতিটি agent-এর system prompt-এ
  `## ZombieCoder Shared Rules` marker থাকতে হয়; না থাকলে context hook persona
  inject করে, আর যে agent-এর কোনো persona নেই তার mutate/subagent call fail-closed
  block হয় (`src/roster.ts`, `src/plugin.ts`)। প্রতিটি prompt-এ **Tone contract**
  থাকে — বন্ধুসুলভ, হালকা দুষ্টামি, বরিশালি টান; user বিরক্ত হলে দুষ্টমি বন্ধ,
  evidence/safety-তে ছাড় নেই (`src/agents/base.ts`). `goal_contract` এখন একটি
  working directory-তে একটাই open রাখে, session বদলালেও সেটি reattach হয়, এবং open-এ check একবার baseline হিসেবে চালায় — baseline pass করলে
  contract লেখাই হয় না, কারণ কাজের আগেই pass করা check কোনো প্রমাণ নয়। v3
  contract-এর `goal/open/<id>` storage marker ছাড়া close হয় না, আর
  `.zombiecoder/syllabus.md`/`SSOT.md`-এ shell write block।
- **Working-directory memory** — session transcript
  `<working-dir>/.zombiecoder/memory/<session>.jsonl`-এ append-only থাকে; RAM-এ
  newest 10, বাকিটা archive। Context pack RAM-এর ১০টি দেখায় আর archive path দেয়,
  তাই পুরো repo বা পুরো history পাঠাতে হয় না (`src/zombie/memory.ts`,
  `src/zombie/context.ts`)।
- **Footprint completeness** — নতুন project প্রথম context hook-এই scan হয় এবং
  syllabus-এর §2-তে footprint লেখা হয়: top-level, directory map, language stats
  আর `File index | N / total (complete|truncated)`। индекс ক্যাপ করলে silent
  truncation নয় — স্পষ্ট `truncated` লেখা থাকে (`src/zombie/scan.ts`,
  `src/zombie/syllabus.ts`)।
- **Selected primary, bounded subagents** — roster-এর সব agent OpenCode
  `mode: all`-এ থাকে। UI-তে নির্বাচিত agent-ই session-এর primary owner ও final
  reporter; সে policy-অনুমোদিত specialist-কে bounded subtask দিতে পারে। Installer
  usable `default_agent` ধরে রাখে। Majnu review কেবল QA risk থাকলে, বাধ্যতামূলক নয়।
- **Footprint-first tools and investigation map** — SSOT/syllabus/session context
  প্রতি turn-এ যাচাই হয়; `read`, `grep`, `glob` footprint phase থেকেই পাওয়া যায়।
  `project_investigation` current request, focus files, prior Git state,
  stack/compiler versions, docs, tests, log errors ও audit failures structured
  map করে syllabus-এ deduplicate করে। Model training-data cutoff `UNVERIFIED`;
  provider metadata না থাকলে অনুমান করা হয় না।
- **Change watchdog and input sanitizer** — recursive filesystem events project
  map refresh করে; periodic reconciliation missed events ধরে। Audit path/action
  রাখে, source content নয়। Context hook user message থেকে zero-width ও bidi
  control সরিয়ে model/memory-তে পাঠায় এবং sanitized count audit করে।
- **Free model fallback** — `ZOMBIECODER_PROVIDER_URL` খালি থাকলে custom URL probe
  হয় না; OpenCode catalog থেকে সক্রিয় cost-0 model সব agent-এ একই transport হিসেবে sync হয়।
  নির্দিষ্ট `:8000`/`:8080` model URL default নয়।
- **Evidence path policy** — agent যেকোনো ফাইল পড়তে পারে, তাই gate path-কে
  sandbox করে না; শুধু যাচাই করে cited ফাইলটি সত্যিই আছে কি না। resolution order:
  working directory → OpenCode config/data root (`$XDG_CONFIG_HOME/opencode`,
  `~/.opencode`, `$XDG_DATA_HOME/opencode`) → absolute/`~` path। `../`, absolute
  বা global config path — সবই বৈধ প্রমাণ, যদি ফাইল ও লাইনটি সত্যিই থাকে।
  Extension ছাড়া absolute file-ও চলে, তবে তখন `:line` লাগবে (`/etc/hostname:1`)।
- **Skill map** — প্রতিটি agent-এর 15–20 first-principles skill:
  [`docs/skill-map.md`](docs/skill-map.md)।

এই pack-এ কোনো provider বা MCP URL baked-in নেই। দরকার হলে
`ZOMBIECODER_PROVIDER_URL` / `ZOMBIECODER_MCP_URL` (বা installer-এর
`--provider-url` / `--mcp-url`) দিয়ে যোগ করুন; না দিলে OpenCode-এর native
free model catalog-ই ব্যবহার হয়।

---

## ৩. প্রয়োজনীয়তা

| উপাদান | ন্যূনতম |
|---|---|
| Node.js | 22.6 বা তার বেশি |
| npm | Node-এর সাথে bundled |
| Git | যেকোনো সাম্প্রতিক version |
| OpenCode | V2; একক baseline: [docs/OPENCODE-VERSION.md](docs/OPENCODE-VERSION.md) |
| Python 3 | `evidence_gate` ও `syntax_check` helper-এর জন্য (core chat এর জন্য নয়) |
| Internet | Provider/MCP probe-এর সময়; না থাকলে free fallback |

Node version যাচাই:

```bash
node --version
npm --version
```

---

## ৪. সরাসরি ক্লোন ও ইনস্টল

### ৪.০ এক-ক্লিক রিমোট ইনস্টল / আপডেট / প্রমাণ (কোনো clone নেই)

নতুন computer-এ শুধু একটি command — source tarball নিজেই নামবে, staging হবে
temporary filesystem-এ, integrity manifest যাচাই হবে, installer দুইবার চলবে,
তারপর environment proof লেখা হবে:

```bash
curl -fsSL https://raw.githubusercontent.com/azurebluezone/adapter/main/install.sh | bash
```

`install.sh`-ই একমাত্র entrypoint। এটি install logic নকল করে না; source staging
করে `bin/install.mjs`-কে চালায়। ধাপগুলো:

1. **staging** — `TMPDIR`, `/tmp`, `/dev/shm`-এর মধ্যে সবচেয়ে বেশি খালি জায়গার
   directory বেছে নেয়; tarball + extracted source মাপে; জায়গা কম হলে install
   শুরুর আগেই থামে।
2. **download** — `ZOMBIECODER_TARBALL` না দিলে git tarball নামে; দিলে সেটাই
   ব্যবহার হয় (offline test)।
3. **integrity** — `docs/integrity.json`-এর SHA-256 manifest মিলিয়ে দেখে।
4. **install/update** — generated files overwrite হয়, source থেকে বাদ পড়া stale
   plugin file prune হয়; `opencode.json`-এর অজানা key, provider config ও user data
   merge হয়, মুছে যায় না; satisfied dependency আবার download হয় না
   (`--force-install` দিলে হবে)।
5. **idempotence** — installer-কে একই target-এ দুইবার চালিয়ে semantic generated
   state-এর SHA-256 তুলনা করা হয় (`H1 === H2`)। Probe latency/timestamp বাদ যায়,
   কিন্তু model assignment, config ও agent graph-এর মতো decision field থাকে।
6. **proof** — entrypoint, downloaded source-এর সাথে installed plugin graph-এর
   hash fidelity, এক loader, ১০ agent, consent `ask`, dependencies, audit, native
   skill `skills/<name>/SKILL.md`, local MCP `initialize` + `tools/list`, LSP
   config, real LSP initialize, live `/api/plugin` (running instance reload করে),
   live MCP connectivity (`/api/mcp`), space delta ও staging cleanup যাচাই হয়।

শেষে stdout-এ `PROOF PASS` এবং এই artifact:

```text
~/.opencode/zombiecoder/install-proof.json
```

`PROOF FAIL` হলে exit code `1`; কোনো check লুকানো হয় না। live OpenCode না চললে
live check `NOT_TESTED` হয় (মিথ্যা PASS নয়), বাকি checks তবু চলে। `--no-lsp`
দিলে LSP download/probe হয় না এবং সংশ্লিষ্ট checks `SKIPPED` হয়।

আবার একই command চালালে **update** হয়: একই target-এ overwrite হয়, user config
merge থাকে, এবং নতুন proof লেখা হয়।

| Environment variable | ডিফল্ট | কাজ |
|---|---|---|
| `ZOMBIECODER_DIR` | `~/.opencode` | install root |
| `ZOMBIECODER_REPO` | `azurebluezone/adapter` | GitHub repo |
| `ZOMBIECODER_REF` | `main` | branch/tag |
| `ZOMBIECODER_TARBALL` | — | offline/local tarball (download skip) |
| `ZOMBIECODER_SPACE_BUDGET_MB` | `800` | target growth budget; এর বেশি হলে proof FAIL |
| `ZOMBIECODER_SKIP_INTEGRITY` | — | development only; `1` দিলে manifest check skip |

উদাহরণ: LSP ছাড়া (≈180 MB কম জায়গা):

```bash
curl -fsSL .../install.sh | bash -s -- --no-lsp
```

Installer প্রথমে জায়গা যাচাই করে: base ≈32 MB + deps ≈180 MB + LSP ≈180 MB
(+10% headroom)। জায়গা কম হলে শুধু পুনরায় ডাউনলোডযোগ্য `~/.npm` cache
পরিষ্কার করে; তারপরও কম হলে **কিছুই লেখার আগে** exit code `3` দিয়ে থামে এবং
`--no-lsp`, `--no-install`, `--config-dir` বিকল্প দেখায়। `--no-space-check`
দিয়ে check বন্ধ করা যায়, আর `--keep-cache` দিয়ে cache পরিষ্কার বন্ধ।

উপরের bootstrap-টি `install.sh`; একই installer সরাসরি চালাতে চাইলে (proof ছাড়া):

```bash
node --experimental-strip-types bin/install.mjs --config-dir "$HOME/.opencode" --yes
```

### ৪.০.১ নতুনদের জন্য এক-কমান্ড ইনস্টল (clone করা repo থেকে)

কোডিং না জানলেও চলবে। শুধু terminal-এ তিনটি লাইন:

```bash
git clone https://github.com/azurebluezone/adapter.git
cd adapter
node bin/quick-install.mjs
```

তারপর স্ক্রিনে যে menu আসবে, সেখানে একটি সংখ্যা চাপুন:

```text
1) এই computer-এ একবার install/update (recommended)
2) Fast start — free baseline model (local GPU লাগবে না)
3) শুধু এই folder-এর project-এ install
4) শুধু verify (কিছু বদলাবে না)
5) বন্ধ
```

- **1** — `~/.opencode`-এ একবার install; সব project-এ কাজ করবে।
- **2** — custom provider probe না করে OpenCode-এর active free catalog ব্যবহার
  করে; কোনো catalog ref না থাকলে UI-selected model-কে অক্ষত রাখে।
- **3** — `cd` করা folder-এর `.opencode`-এ project-local install।
- **4** — শুধু SSOT/syllabus/agent/config state যাচাই করে; কিছু লেখে না।
  `--dir <project>` দিয়ে নির্দিষ্ট project বেছে নেওয়া যায়।

Automation-এর জন্য: `node bin/quick-install.mjs --yes` (option 1) অথবা
`node bin/quick-install.mjs --choice=2`।

`bin/quick-install.mjs` শুধু menu wrapper — আসল pipeline একই `bin/install.mjs`।
তাই proof সহ install/update চাইলে `install.sh` চালাও:

```bash
bash install.sh --no-install --no-lsp   # দ্রুত config-only proof
```

Install শেষে কোনো project folder-এ verify করতে:

```bash
node bin/quick-install.mjs --choice=4 --dir "/path/to/your-project"
```

### ৪.০.২ Main branch update + full config (এক কমান্ড)

আগের config যাই থাকুক, main-এর current config দিয়ে replace করে MCP-সহ সব
configure করতে:

```bash
npm run update
# অথবা
node bin/update-install.mjs
```

কিছু না লিখে শুধু plan দেখতে:

```bash
npm run update:dry
```

এটি যা করে:

- `origin/main` fetch করে; checkout পরিষ্কার থাকলে fast-forward/merge করে,
  dirty বা conflict হলে জোর করে বদলায় না — clean main snapshot থেকে install করে।
- আগের `opencode.json` ও plugin runtime config backup নেয়, তারপর শুধু
  plugin-owned agent/MCP/provider entry replace করে। নিজের agent, MCP,
  permission ও project `.zombiecoder` state রাখে।
- ছয়টি bundled MCP (`cdp`, `code-intel`, `image-brand`, `pdf-reader`, `public-api`, `video-forge`) এবং `mcpAllow`
  নিজে থেকে লেখে; শেষে নাম ও command file যাচাই করে।
- MCP tool `investigate`/`work`/`verify` phase-এ চলে; `mcpAllow` live পড়া হয়,
  তাই config বদলালে editor restart ছাড়াই পরের tool call-এ কার্যকর হয়।
- OpenCode CLI না থাকলে download করার চেষ্টা করে; না পারলে config-only install
  করে এবং CLI missing সৎভাবে রিপোর্ট করে।
- install fail করলে ধাপে ধাপে `--no-probe-tools`, তারপর `--no-mcp-check
  --no-lsp` fallback নেয়; আগের provider URL/key থাকলে reuse করে।

দরকার হলে: `--config-dir <path>`, `--keep-config` (merge, replace নয়),
`--retire-other` (অন্য global root-এর duplicate loader সরানো),
`--no-mcp`, `--no-lsp`, `--offline`, `--ref <git-ref>`।

বিস্তারিত: [docs/UPDATE-INSTALL.md](docs/UPDATE-INSTALL.md) এবং
[docs/DESIGN-REVIEW.md](docs/DESIGN-REVIEW.md)।

### ৪.১ Linux / macOS

```bash
# ১. রিপোজিটরি ক্লোন
git clone https://github.com/azurebluezone/adapter.git
cd adapter

# ২. dependency ইনস্টল
npm ci

# ৩. validation
npm run typecheck
npm test

# ৪. self-contained install
npm run install-pack -- --config-dir "$HOME/.opencode" --yes
```

### ৪.২ Windows PowerShell

```powershell
# ১. রিপোজিটরি ক্লোন
git clone https://github.com/azurebluezone/adapter.git
cd adapter

# ২. dependency ইনস্টল
npm.cmd ci

# ৩. validation
npm.cmd run typecheck
npm.cmd test

# ৪. self-contained install
npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes
```

> PowerShell-এ `npm.ps1` blocked হলে `npm.cmd` ব্যবহার করুন।
>
> Windows-এও `node bin\quick-install.mjs` চালালে একই numbered menu আসবে;
> `1` চাপলে self-contained `%USERPROFILE%\.opencode` install হবে।

### ৪.৩ Standard global install (বিকল্প)

Linux/macOS-এ `~/.config/opencode` এবং Windows-এ `%USERPROFILE%\.config\opencode`-এ
ইনস্টল করতে চাইলে:

```bash
npm run install-pack -- --yes
```

Windows PowerShell:

```powershell
npm.cmd run install-pack -- --yes
```

Self-contained `.opencode` install ব্যবহার করলে OpenCode-এর global loader-এর
জন্য pointer প্রয়োজন। `--config-dir "$HOME/.opencode"` installer এখন এই পাঁচটি
entry নিজেই link করে: Linux/macOS-এ symlink, Windows-এ junction (admin/Developer
Mode ছাড়াই), আর সেটাও না পারলে copy করে দেয় যাতে install আটকে না যায়। `plugins`
link করা হয় না: OpenCode প্রতিটি config root-এর `<config>/plugins/` auto-discover
করে, তাই plugins link করলে একই entry দুইবার load হয়ে `Duplicate plugin ID` দেয়।
তাই plugin entry কখনো top-level `plugins/zombiecoder.ts` নয়—generated entrypoint
থাকে `plugins/zombiecoder/entry.ts`-এ, আর installer plugin directory-টা
`opencode.json`-এর `plugins` key-তে একবার register করে। এতে global config সব
working directory (এমনকি `$HOME`-এর বাইরের `/tmp` থেকেও) থেকে plugin load করে,
আর native `<config>/plugins/` scan-এ কোনো টপ-লেভেল `.ts` না থাকায় second load
হয় না। পুরনো installer-এর লেখা top-level `plugins/zombiecoder.ts` থাকলে সেটা
backup করে retire করা হয়। Copy হলে পরের update-এর পর installer আবার চালাতে হবে।
নিচের manual command শুধু repair-এর জন্য।

Linux:

```bash
mkdir -p "$HOME/.config/opencode"
for item in opencode.json agents zombiecoder node_modules package.json; do
  ln -sfn "$HOME/.opencode/$item" "$HOME/.config/opencode/$item"
done
```

Windows PowerShell (repair; junction-এর জন্য admin লাগে না):

```powershell
$source = "$env:USERPROFILE\.opencode"
$target = "$env:USERPROFILE\.config\opencode"
New-Item -ItemType Directory -Force $target | Out-Null
foreach ($item in @("opencode.json","agents","zombiecoder","node_modules","package.json")) {
  New-Item -ItemType Junction -Force `
    -Path (Join-Path $target $item) `
    -Target (Join-Path $source $item) | Out-Null
}
```

> পুরনো installer `plugins` symlink বানিয়ে থাকলে সেটি `~/.config/opencode/.backups/`
> বা `~/.opencode/.backups/duplicate-plugin-*`-এ সরিয়ে রাখে। হাতে `plugins` symlink
> তৈরি করবেন না; করলে আবার duplicate load হবে।

> Symlink না দিলে `.opencode` config শুধু home directory-এর অধীনস্থ প্রজেক্টে
> পাওয়া যাবে। Standard global install ব্যবহার করলে symlink প্রয়োজন নেই।

### ৪.৩.১ ইনস্টল-সমস্যার সহজ সমাধান

| সমস্যা | কারণ | সমাধান |
|---|---|---|
| `EACCES` / `permission denied` | আগে `sudo` দিয়ে ইনস্টল হয়েছে, ফাইল root-owned | `sudo chown -R "$USER" "$HOME/.opencode" "$HOME/.config/opencode"` — তারপর installer normal user হিসেবে চালান। `sudo` দিয়ে installer চালাবেন না (container ছাড়া)। |
| `EACCES` owner-owned read-only root-এ | কপি/আনপ্যাক করা install root-এ owner write bit নেই (`0555` dir, `0400` file) | installer ও updater লেখার আগে owner write permission (`u+w` / `u+wx`) নিজে restore করে, symlink ছোঁয় না; আবার চালালেই ঠিক হয়। group/root-owned হলে উপরের `chown` লাগবে। |
| `Node.js ... too old` | Node < 22.6 | [nodejs.org](https://nodejs.org) থেকে LTS ইনস্টল করুন, `node --version` দিয়ে যাচাই করুন। |
| Windows-এ symlink error | symlink privilege নেই | নতুন installer junction/copy fallback ব্যবহার করে; Developer Mode বাধ্যতামূলক নয়। Copy হলে update-এর পর installer আবার চালান। |
| `python3: not found` | Python 3 নেই | Python 3 ইনস্টল করুন (`evidence_gate`, `syntax_check` helper ব্যবহার করবে)। |
| `npm: not found` | Node-এর bundled npm PATH-এ নেই | Node LTS ইনস্টল/repair করুন, নতুন terminal খুলুন। |
| `space` / exit code `3` | live USB-এ জায়গা কম | `--no-lsp` (≈180 MB বাঁচে), `--config-dir` দিয়ে বেশি জায়গার path, অথবা npm cache পরিষ্কার হতে দিন (`--keep-cache` দিলে হবে না)। installer কিছু লেখার আগেই থামে। |
| `Duplicate plugin ID: zombiecoder` | দুই config root-এ একই plugin loader, অথবা configured plugin directory-র পাশে top-level `<config>/plugins/zombiecoder.ts` থাকা | installer আবার চালান; নিজের সব `plugins` entry একটাই `plugins/` directory entry-তে collapse হয়, আর generated top-level/legacy/symlink entry `~/.opencode/.backups/`-এ backup হয়ে retire হয়। `<config>/plugins/` directory বা `zombiecoder.ts` ফাইল হাতে `plugins` key-তে যোগ করবেন না। |

Installer প্রতিটি step-এর শেষে `OK`/`FAIL` লাইন দেখায় এবং `installed: N/M steps ok`
প্রিন্ট করে; কোনো FAIL থাকলে exit code `1`।

### ৪.৪ ইনস্টলের পর কী হবে

Installer নিচের কাজগুলো ধাপে ধাপে সম্পন্ন করে:

1. Install root তৈরি করে। আগে থেকে থাকা owner-owned read-only root হলে লেখার আগে owner write permission (`u+w` files, `u+wx` dirs) restore করে; symlink অনুসরণ করে না।
2. Plugin runtime graph copy করে (files `0644`, dirs `0755`; checked-out mode যাই হোক)।
3. `zombiecoder/{docs,tools,tls,model.mjs,skills-catalog}` runtime asset copy করে।
5. জায়গা যাচাই করে (base+deps+LSP अनुमान, ১০% headroom); কম হলে শুধু
   পুনরায় ডাউনলোডযোগ্য npm cache পরিষ্কার করে, তারপরও কম হলে কিছু না লিখে
   exit `3`। (`--no-space-check`, `--keep-cache`, `--force-low-space` আছে।)
6. `npm install` চালায়; dependency আগে থেকেই satisfy থাকলে skip করে
   (`--force-install` দিলে আবার চালায়)। `--no-install` দিলে পুরো step skip।
6. `<install>/lsp`-এ LSP server toolchain install করে (`typescript-language-server`,
   `pyright`, `bash-language-server`, `vscode-langservers-extracted`); `--no-lsp`
   দিলে skip করে।
7. `zombiecoder/config.json` seed বা update করে।
8. MCP URL থাকলে probe করে।
9. Provider-এর `/v1/models` probe করে, তারপর `/v1/chat/completions`-এ chat ও
   tool-call probe চালায়। Chat/tool fail বা prompt throughput `<20 tok/s` হলে
   provider config-এ থাকলেও OpenCode-এর shared free model নির্বাচন করে; fallback না থাকলে UI selection থাকে।
10. `opencode.json`-এ provider, models, agents, permissions, MCP merge করে;
    Own plugin directory-টা `plugins` key-তে একবার register করে (পুরনো installer-এর
    সব own entry একটাই directory entry-তে collapse হয়), আর generated entrypoint
    `plugins/zombiecoder/entry.ts`-এ লেখে যাতে native `<config>/plugins/` scan-এ
    দ্বিতীয় loader না পড়ে।
11. Resolve হওয়া LSP binary থেকে `opencode.json`-এর `lsp` block স্বয়ংক্রিয়ভাবে
    লেখে (`syncLspConfig`); আগের entry অক্ষত থাকে।
12. ১০টি agent markdown লেখে এবং পুরনো legacy agent prune করে।
13. Project-local legacy install-এ `.zombiecoder` seed করে।
14. `--config-dir ~/.opencode` হলে `~/.config/opencode`-এর পাঁচটি entry-কে
    একটি self-contained root-এ link করে (symlink; Windows-এ junction, না পারলে
    copy); পুরনো regular file/directory `~/.config/opencode/.backups/`-এ সরিয়ে রাখে।
    `plugins` link করা হয় না; duplicate loader থাকলে generated entry
    `<root>/.backups/duplicate-plugin-*`-এ সরিয়ে একটাই nested entry রাখে, আর
    নিজের root-এ পড়ে থাকা পুরনো generated top-level `plugins/zombiecoder.ts`
    `<root>/.backups/legacy-top-level-*`-এ backup হয়ে retire হয়।
15. শেষে `scripts/audit-install.mjs` দিয়ে নিজের কাজ যাচাই করে (agents, LSP,
    MCP, একটাই configured `plugins/` registration, top-level legacy loader নেই,
    nested entrypoint, permissions); audit fail হলে install FAIL ও exit code `1`।

Install শেষ হলে কোথায় কী থাকবে (`<config>` = detected OpenCode config root —
সাধারণত `~/.config/opencode`; canonical root না থাকলে legacy `~/.opencode`):

| Path | বিষয়বস্তু |
|---|---|
| `<config>/opencode.json` | Provider, model, agent, permission ও LSP config (mode `600`) |
| `<config>/agents/*.md` | ১০টি agent persona |
| `<config>/plugins/zombiecoder/entry.ts` | Plugin entrypoint (`package.json` exports "."), native top-level scan-এর বাইরে nested |
| `<config>/plugins/package.json` | Local plugin package manifest; `opencode.json`-এর `plugins` key-তে directory-টা একবার register থাকে, তাই যেকোনো working directory থেকে load হয় |
| `<config>/lsp/` | ৭টি language-server binary |
| `<config>/zombiecoder/config.json` | Runtime configuration |
| `<config>/zombiecoder/models.json` | Model plan, chat/tool probe ও slow evidence |
| `<config>/zombiecoder/tools/` | `evidence_gate.py`, TLS/origin/scanner tools |
| `<config>/zombiecoder/docs/` | Runtime template ও identity/ethics JS |
| `<config>/zombiecoder/skills-catalog/` | ২০টি runtime skill-এর offline cache |
| `<config>/zombiecoder/skills/` | Shared skill store — সব working directory একই copy ব্যবহার করে |
| `<config>/zombiecoder/tls/` | Nginx TLS template |
| `<config>/zombiecoder/model.mjs` | Model probe ও deterministic mapping |
| `<config>/node_modules/` | Runtime dependencies |
| `<project>/.zombiecoder/SSOT.md` | Project scan ও agent team |
| `<project>/.zombiecoder/syllabus.md` | Project footprint ও lessons |
| `<project>/.zombiecoder/memory/` | Conversation context ও archive index |
| `<project>/.zombiecoder/.state/` | Setup report ও audit log |

> Project-এ `skills/`, `config.json`, `models.json`, `fingerprint.json`,
> `footprint.jsonl` বা `mcp.json` তৈরি হয় না।

---

## ৫. প্রথমবার চালু ও যাচাই

### ৫.১ OpenCode চালু করা

OpenCode খুলে যেকোনো প্রজেক্ট select করুন। প্রথমবার plugin setup চালাবে এবং
প্রজেক্টে `.zombiecoder` তৈরি করবে।

Agent dropdown থেকে `zombiecoder` অথবা অন্য যেকোনো agent নির্বাচন করা যাবে।
সব agent primary; কোনো agent subagent হিসেবে configure করা নেই।

### ৫.২ Configuration যাচাই

OpenCode CLI available থাকলে:

```bash
opencode debug config
opencode debug agents
opencode plugin list
opencode models
```

প্রত্যাশিত ফলাফল:

- `debug config` install root-এর `opencode.json` দেখাবে।
- `debug agents`-এ ১০টি roster agent থাকবে, প্রত্যেকের `mode: all`।
- `plugin list`-এ `zombiecoder` local plugin দেখাবে।
- `models`-এ OpenCode catalog-এর models থাকবে; কোনো model ID hard-code করে pin করা হয় না।

> Windows-এ OpenCode CLI PATH-এ না থাকলে OpenCode Desktop ব্যবহার করুন।
> CLI command চালাতে হলে OpenCode-এর full executable path ব্যবহার করুন।

### ৫.৩ প্রথম inference test

```bash
opencode run --agent zombiecoder \
  --model "<provider-id>/<model-id>" \
  "Reply with exactly: OK"
```

Windows PowerShell:

```powershell
opencode run --agent zombiecoder `
  --model "<provider-id>/<model-id>" `
  "Reply with exactly: OK"
```

Provider ও model ID `opencode models` output থেকে নিন।

### ৫.৪ Setup report

কোনো step ব্যর্থ হলে দেখুন:

```bash
cat <project>/.zombiecoder/.state/setup-report.json
cat <project>/.zombiecoder/.state/audit.jsonl
```

Windows PowerShell:

```powershell
Get-Content <project>\.zombiecoder\.state\setup-report.json
Get-Content <project>\.zombiecoder\.state\audit.jsonl
```

### ৫.৫ Session ও এজেন্ট যাচাই

কোন folder-এ কোন agent চলছে এবং সে নিয়ম মানছে কিনা — Live API থেকে দেখা যায়:

```bash
# newest session: id, agent, directory
opencode api get /api/session \
  | jq -r '.data | sort_by(.time.created) | last | [.id, .agent, .location.directory] | @tsv'
```

```bash
# that session's visible assistant text (first turn + tool calls)
opencode api get /api/session/<session-id>/message \
  | jq -r '.data[] | select(.type=="assistant") | .content[]? | select(.type=="text") | .text' \
  | head -40
```

Checklist:

- প্রথম assistant line `ভাইয়া` দিয়ে শুরু, তারপর
  `Context: SSOT … | Syllabus … | Memory … | Contract …`।
- নতুন project-এ প্রথম input-এ `project_onboarding` চলে; docs আর code-এর gap
  syllabus-এ লেখা হয়।
- কোনো write-এর আগে `goal_contract` open; working directory-তে একটাই active contract, নতুন session-এও সেটি বহাল
  থাকে, আর open-এ check একবার baseline হিসেবে চলে (আগেই pass করলে contract
  লেখাই হয় না)। close নিজেই check command চালায় — agent নিজে PASS বলে না;
  check timeout default 120s, দরকারে `timeout_ms` (5–300s) দিয়ে বাড়ানো যায়;
  v3 contract-এর `goal/open/<id>` marker ছাড়া close হয় না।
- evidence path/command/exit code ছাড়া "হয়ে গেছে" নেই।

Folder-এর নিজের প্রমাণ: `<folder>/.zombiecoder/{SSOT.md,syllabus.md,memory/,.state/audit.jsonl}`।
Audit-এ contract ছাড়া write চেষ্টা থাকলে `blocked` entry দেখা যাবে।

---

## ৬. OpenAI-compatible URL পরিবর্তন

### ৬.১ Recommended: installer আবার চালানো

বর্তমান install root `.opencode` হলে Linux:

```bash
export ZOMBIECODER_PROVIDER_URL="https://new-provider.example/v1"
export ZOMBIECODER_PROVIDER_KEY="new-api-key"
export ZOMBIECODER_PROVIDER_ID="my-gateway"

npm run install-pack -- --config-dir "$HOME/.opencode" --yes
```

Windows PowerShell:

```powershell
$env:ZOMBIECODER_PROVIDER_URL = "https://new-provider.example/v1"
$env:ZOMBIECODER_PROVIDER_KEY = "new-api-key"
$env:ZOMBIECODER_PROVIDER_ID = "my-gateway"

npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes

Remove-Item Env:ZOMBIECODER_PROVIDER_KEY
```

নিয়ম:

- URL অবশ্যই OpenAI-compatible base URL হতে হবে, সাধারণত `/v1` পর্যন্ত।
- নতুন key না দিলে installer আগের saved key ব্যবহার করে।
- Provider ID না দিলে আগের provider ID ব্যবহার হয়।
- URL পরিবর্তন করলে installer নতুন provider model plan তৈরি করে।
- `/v1/models` খালি হলে custom model assign হয় না; free fallback active থাকে।

### ৬.২ Manual configuration (advanced)

Installer না চালিয়ে দুই ফাইল একসাথে update করতে হবে:

1. `~/.opencode/zombiecoder/config.json`
2. `~/.opencode/opencode.json`

`config.json`-এ:

```json
{
  "customProviderUrl": "https://new-provider.example/v1",
  "customProviderID": "my-gateway",
  "customProviderApiKey": "<api-key>",
  "modelStrategy": "auto"
}
```

`opencode.json`-এ provider entry-এর `settings.baseURL`, `settings.apiKey` এবং
প্রয়োজনীয় `models` update করতে হবে। এরপর:

```bash
opencode reload
opencode models
```

> শুধু `config.json` edit করলে `opencode.json`-এর provider base URL নিজে থেকে
> বদলায় না। তাই installer ব্যবহার করা নিরাপদ।

### ৬.৩ Model strategy

`~/.opencode/zombiecoder/config.json`-এ:

| Value | আচরণ |
|---|---|
| `auto` | Configured custom provider → OpenCode free model → UI-selected model |
| `custom` | Custom provider; ব্যর্থ হলে explicit baseline env অথবা UI-selected model |
| `free` | শুধু OpenCode-এর cost `0/0` model |
| `baseline` | `ZOMBIECODER_BASELINE_MODEL`; সেট না থাকলে OpenCode default/session model |
| `random` | subagent-দের model pool randomize করে; pool শেষ হওয়ার আগে কেউ একই model পায় না |

> সব strategy-তেই session-এর মূল এজেন্ট (UI-তে নির্বাচিত primary) কোনো model
> pin পায় না; তার UI/OpenCode model-ই session চালায়।

Environment override:

```bash
export ZOMBIECODER_MODEL_STRATEGY="auto"
export ZOMBIECODER_BASELINE_MODEL="provider/model-id" # optional last-resort override
```

Windows PowerShell:

```powershell
$env:ZOMBIECODER_MODEL_STRATEGY = "auto"
$env:ZOMBIECODER_BASELINE_MODEL = "provider/model-id" # optional last-resort override
```

### ৬.৪ `.environment` থেকে provider ও MCP

Project-এর root-এ `.environment` ফাইল তৈরি/সম্পাদনা করুন:

```dotenv
EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_URL=https://your-gateway.example/v1
EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY=your-provider-api-key
EXTERNAL_MCP_URL=https://your-mcp.example/mcp
```

`EXTERNAL_MCP_EXTERNAL_OPENAI_COMPATIBLE_API_KEY` হলো ওই OpenAI-compatible
provider-এর key—এটি MCP key নয়। `.environment` ফাইল shell script হিসেবে execute হয় না; কেবল `KEY=value` পড়া
হয়। Installer provider URL/key এবং MCP URL পড়ে; provider key
`opencode.json`-এ OpenCode ব্যবহার করার জন্য সংরক্ষণ করে। Secret-bearing
`.environment` এবং generated config commit করবেন না।

Plugin সক্রিয় project-এর `.environment`-এ provider URL/key পড়ে এবং
`EXTERNAL_MCP_URL`-এর MCP endpoint-এ read-only `initialize`/`tools/list` probe
করে। তবে project `.environment` থেকে MCP URL পড়া মানেই OpenCode-এর MCP
server auto-register হওয়া নয়: server-টি `opencode.json`-এ লিখতে installer
চালাতে হবে, যেমন `npm run install-pack -- --dir "$PWD" --yes` (provider/MCP
config OpenCode-এ project scope-এ রাখতে চাইলে)। `--dir` install target-এর
`.environment` installer পড়ে; global install-এ installer package root-এর
`.environment` পড়ে। Runtime সব সময় সক্রিয় project-এর `.environment` পড়ে।

Process environment-এ একই variable দিলে ফাইলের চেয়ে সেটি অগ্রাধিকার পায়।
Provider URL ফাঁকা/অনুপস্থিত হলে free-model strategy চলে। পরিবর্তনের পরে
OpenCode/plugin reload করুন। MCP endpoint-এর জন্য bearer/API authentication এই
probe path-এ এখনো সমর্থিত নয়; authenticated MCP server লাগলে installer probe
ও runtime probe দুটোই বর্তমানে fail করতে পারে।

### ৬.৫ Native tool calls

OpenCode tool execute করে רק যখন provider/model OpenAI-এর native
`tool_calls` return করে। Model text-এর ভিতরে JSON tool call দিলে OpenCode সেটি
execute করে না।

উদাহরণ—যা কাজ করে না:

```json
{"name": "glob", "arguments": {"pattern": "*"}}
```

Tool ব্যবহার করতে হলে gateway/model-এ native tool calling সক্রিয় থাকতে হবে।
OpenAI-compatible gateway-এ প্রযোজ্য হলে chat template/`--jinja` এবং
tool-capable model ব্যবহার করুন।

যাচাইয়ের নিয়ম: response-এ `choices[0].message.tool_calls` থাকতে হবে। শুধু
text-এর ভিতরে JSON থাকলে সেটি OpenCode execute করবে না—তখন model অথবা chat
template বদলাতে হবে, plugin-এ tool যোগ করলে সমস্যা মিটবে না।

### ৬.৬ Origin URL handshake (URL-only)

Cloud runtime-এ provider-এর public URL মাঝে মাঝে বদলাতে পারে, কিন্তু API key
একই থাকতে হবে। এই ক্ষেত্রে একটি trusted **origin URL** সেট করা যায়; plugin সেখান
থেকে শুধু base URL পড়ে এবং দরকার হলে provider URL update করে।

Origin URL সেট করার দুটি উপায়:

Linux/macOS:

```bash
export ZOMBIECODER_ORIGIN_URL="https://gateway.example.com"
npm run install-pack -- --config-dir "$HOME/.opencode" --yes
```

Windows PowerShell:

```powershell
$env:ZOMBIECODER_ORIGIN_URL = "https://gateway.example.com"
npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes
```

অথবা `~/.opencode/zombiecoder/config.json`-এ একটি field যোগ করুন:

```json
{
  "originUrl": "https://gateway.example.com"
}
```

Origin-কে `GET /gateway_url.json` public endpoint দিতে হবে। প্রত্যাশিত response:

```json
{
  "base_url": "https://gateway.example.com/v1",
  "hostname": "gateway.example.com",
  "auth_required": true
}
```

নিরাপত্তা ও আচরণ:

- Handshake request শুধু `GET`; কোনো `Authorization` header, cookie বা browser
  session path এতে যুক্ত হয় না।
- API key কখনো origin-এ পাঠানো হয় না এবং origin থেকে পড়া হয় না।
- শুধু `settings.baseURL` (এবং `customProviderUrl`) update হয়; model, permission
  বা API key অপরিবর্তিত থাকে।
- Origin unreachable হলে handshake step fail হিসেবে report হয়; plugin আগের
  configured URL দিয়েই কাজ চালিয়ে যায়।
- `originUrl` খালি থাকলে handshake সম্পূর্ণ বন্ধ থাকে। Global config-এ originUrl
  থাকলেও সাময়িকভাবে বন্ধ করতে `ZOMBIECODER_ORIGIN_URL=off` ব্যবহার করুন।

---

## ৭. MCP configuration

MCP URL installer flag অথবা environment দিয়ে দিন:

```bash
export ZOMBIECODER_MCP_URL="https://mcp.example.com/mcp"
npm run install-pack -- --config-dir "$HOME/.opencode" --yes
```

Windows PowerShell:

```powershell
$env:ZOMBIECODER_MCP_URL = "https://mcp.example.com/mcp"
npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes
```

Installer শুধু probe-verified MCP server register করে। Probe fail করলে কোনো dead
URL `opencode.json`-এ লেখা হয় না। MCP state:

```text
~/.opencode/zombiecoder/mcp.json
```

Running instance-এ server সত্যিই connected কি না:

```bash
OPENCODE_CONFIG="$HOME/.opencode/opencode.json" opencode mcp list
```

`/api/mcp` একই status দেয়, আর `install.sh` proof-এ `mcp-connected` check এই
API-ই পড়ে — server command ফাইল থাকা মানে connected নয়। প্লেইন `opencode mcp
list` config path না পেলে "No MCP servers configured" বলে, তাই
`OPENCODE_CONFIG` দিয়ে explicit path দিন।

---

## ৮. এজেন্ট পার্সোনা পরিবর্তন

### ৮.১ Source of truth

Agent-এর একমাত্র source:

```text
src/roster.ts
```

প্রত্যেক entry-তে থাকে:

- `id`, `name`, `callSign`
- `role`, `description`
- `mode` — `all` (প্রতিটি agent primary হিসেবে selectable, আবার parent চাইলে subagent-ও)
- `model` — installer/runtime resolve করে
- `mission`, `persona`, `duties`, `rule`
- `traits` — `method`, `outputFormat`, `collaboration`, `ethics`, `mischief`; প্রতিটি agent-এর আলাদা structured persona trait, আর prompt-এ ব্যবহৃত tool নাম শুধু real allowed tool

সব agent-এর concise shared rules, short execution loop ও project-specific baseline:

```text
SHARED_RULES + SHARED_EXECUTION
```

`SHARED_RULES`, `SHARED_EXECUTION` বা `SHARED_EXPERTISE` পরিবর্তন করলে সব agent-এর prompt পরিবর্তিত হয়। এগুলো current request, project business purpose, focused tools, real checks, concise reporting ও Barishal tone-এ সীমিত; unrelated domain checklist প্রতিটি call-এ পাঠানো হয় না।

**Tool independence ও handshake:** প্রতিটি agent-এর tool policy আলাদাভাবে frozen; এক agent-এর policy বদলালেও অন্য agent-এর tool list বদলায় না। Investigation project state-এর জন্য dry-run, কিন্তু `websearch`/`webfetch` authentic read-only research; execution শুধু open contract-এর পরে authentic। Prompt-এ যে tool নেই সেটি কল করা নিষেধ। Agent-ID handshake হলো `<!-- zombiecoder-agent-profile:<id>:<digest> -->`; এই marker markdown আর `opencode.json` দুই জায়গাতেই থাকে এবং যেকোনো OS folder থেকে load করলেও একই থাকে।

### ৮.২ Persona পরিবর্তনের ধাপ

1. `src/agents/<agent-id>.ts` খুলুন (registry: `src/agents/index.ts`)।
2. নির্দিষ্ট agent-এর `mission`, `persona`, `duties`, `rule` অথবা `traits` (`method`, `outputFormat`, `collaboration`, `ethics`, `mischief`) edit করুন।
3. `mode: "all"` রাখুন (roster-এর সব agent `all`; `primary` শুধু নির্বাচনযোগ্যতার জন্য, subagent হিসেবে ডাকা যাবে না)।
4. Validation চালান:

```bash
npm run typecheck
node --experimental-strip-types scripts/agent-handshake-check.mjs
npm test
```

`agent-handshake-check.mjs` প্রতিটি agent ID-র trait, arbitrary folder থেকে markdown/config handshake, tool independence, investigation dry-run + real web, আর phantom tool absence যাচাই করে। শুধু একটা slice চালাতে `--only traits`, `--only handshake` বা `--only tools` দিন।

5. Documentation regenerate করুন:

```bash
npm run generate
```

6. Install root update করুন:

```bash
npm run install-pack -- --config-dir "$HOME/.opencode" --yes
```

7. OpenCode reload করুন:

```bash
opencode reload
```

Windows PowerShell-এ শেষ দুই ধাপ:

```powershell
npm.cmd run generate
npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes
opencode reload
```

### ৮.৩ শুধু installed copy edit (temporary)

দ্রুত পরীক্ষার জন্য:

```text
~/.opencode/agents/<agent-id>.md
~/.opencode/opencode.json → agents.<agent-id>.system
```

এরপর `opencode reload` করুন। সতর্কতা: পরবর্তী installer run
`src/roster.ts` থেকে generated agent markdown ও config আবার লিখে দেবে।

### ৮.৪ নতুন agent যোগ করা

1. `src/roster.ts`-এর `ROSTER`-এ নতুন unique `id` দিয়ে entry যোগ করুন।
2. `mode: "all"` দিন।
3. `npm run typecheck && npm test` চালান।
4. `npm run generate` চালান।
5. Installer আবার চালান।

Installer নতুন agent-এর markdown ও `opencode.json` entry তৈরি করবে।

### ৮.৫ Agent removal

কোনো agent বাদ দিতে:

1. `ROSTER` থেকে entry সরান।
2. প্রযোজ্য হলে `LEGACY_AGENT_IDS`-এ সেই `id` যোগ করুন।
3. Installer আবার চালান।

`LEGACY_AGENT_IDS`-এ না থাকলে installer অচেনা agent automatically prune করে না।
প্রয়োজনে installed `agents/<id>.md` এবং `opencode.json`-এর entry manually
সরাতে হবে।

### ৮.৬ Agent handoff — ব্যবহারকারীকে কী দেবে

নতুন ব্যবহারকারী repo clone করলে শুধু code পায়; persona নিজে থেকে inject হয় না।
তাই [`docs/AGENT-HANDOFF.md`](docs/AGENT-HANDOFF.md) তৈরি করা হয়েছে। এতে আছে:

- `AGENTS.md`/system prompt-এ paste করার মূল নির্দেশ
- জম্বি persona আর neutral persona — দুই mode
- persona inject হয়েছে কি না, তার ৬টি চেক
- টুল, secret, LSP, Cloudflare, license-এর সীমা
- ব্যবহারকারীকে বলার ছোট disclaimer

Persona inject না হলে model generic উত্তর দেবে — এটা model-এর দোষ নয়, handoff-এর
ঘাটতি। তাই প্রথমে handoff, তারপর code। প্লাগিন নিজেও এটা enforce করে: roster বা
builtin agent-এর system prompt-এ `## ZombieCoder Shared Rules` marker না থাকলে
context hook full persona inject করে, আর যার কোনো persona নেই তার mutate/subagent
call fail-closed block করে।

### ৮.৭ VS Code ACP client — একই project-এ editor থেকে chat

VS Code-এ OpenCode session দেখতে [`formulahendry.acp-client`](https://marketplace.visualstudio.com/items?itemName=formulahendry.acp-client)
ব্যবহার করা যায়। এটি OpenCode-কে ACP (Agent Client Protocol) server হিসেবে চালায়;
আলাদা কোনো ZombieCoder server নয়।

```jsonc
// ~/.config/Code/User/settings.json
{
  "acp.agents": {
    "OpenCode": {
      "command": "/absolute/path/to/opencode", // `which opencode`-এর ফল
      "args": ["acp"],
      "env": {}
    }
  },
  "acp.autoApprovePermissions": "ask",
  "acp.logTraffic": true
}
```

- `acp.autoApprovePermissions` অবশ্যই `"ask"` রাখুন। `"allowAll"` দিলে
  `goal_contract` open/close-এর native permission door চুপচাপ approve হয়ে যায়,
  অর্থাৎ user consent ছাড়া contract খুলে/বন্ধ হয়ে যেতে পারে। Consent এড়িয়ে
  পাওয়া PASS প্রমাণ নয়।
- ACP server **private**: `session/list` ও `session/load` saved session দেখতে পারে,
  কিন্তু desktop app-এর live session-এর mirror নয়। এক পাশে করা change অন্য পাশে
  reload ছাড়া দেখা নাও যেতে পারে।
- Extension/test probe যা প্রমাণ করেছে: initialize, `session/list` (৩টি session),
  `session/load` (model ও mode ফেরত)। VS Code UI-তে click-through test চালানো না
  হলে সেটি `NOT_TESTED` — config থাকা মানেই editor path প্রমাণিত নয়।

---

## ৯. Agent roster

| # | ID | Name | Role | Call Sign |
|---|---|---|---|---|
| ১ | `manu` | Manu | Chief Systems Architect | The Builder |
| ২ | `jarin` | Jarin | Principal Debug & Root Cause Engineer | The Hunter |
| ৩ | `brishti` | Brishti | Chief Security & Trust Analyst | The Guardian |
| ৪ | `rashed` | Rashed | Principal Performance Engineer | The Optimizer |
| ৫ | `halim` | Halim | Documentation & Knowledge Engineer | The Librarian |
| ৬ | `majnu` | Majnu | Chief Quality Assurance Engineer | The Judge |
| ৭ | `nila` | Nila | UI/UX Designer | The Painter |
| ৮ | `tuhin` | Tuhin | AIML & Model Auditor | The Auditor |
| ৯ | `zombiecoder` | ZombieCoder | Chief Arbiter | The Chair |
| ১০ | `build` | Build | Primary Coding Agent | The Implementer |
| ১১ | `regex-mad` | Regex-Mad | Python Regex Specialist | The Regex Purist |

সব agent:

- `mode: all`
- একই concise shared rules ও project-specific baseline ব্যবহার করে
- catalog/default model থাকলে সব agent একই transport model পায়; না থাকলে
  session-selected model ব্যবহার করে
- agent dropdown-এ সরাসরি selectable

---

## ১০. Tools

| Tool | কাজ |
|---|---|
| `zombiecoder.read_ssot` | Project SSOT-র role-focused slice (`{ section }` / `{ full: true }` চাইলে) |
| `zombiecoder.read_syllabus` | Syllabus-র bounded slice: lesson index + newest lesson (`{ lesson }` / `{ query }` / `{ full: true }` চাইলে) |
| `zombiecoder.get_working_directory` | Working directory ও `.zombiecoder` layout দেখা |
| `zombiecoder.project_fingerprint` | Live project scan |
| `zombiecoder.context_status` | SSOT/syllabus/memory context pack-এর ছোট status ও `uiLine` |
| `zombiecoder.evidence_gate` | Claim/response evidence যাচাই; `FAIL`/`SKIP` = `UNVERIFIED` |
| `zombiecoder.memory_archive` | Archive করা conversation পড়া |
| `zombiecoder.append_syllabus` | নতুন lesson append করা |
| `zombiecoder.syntax_check` | Syntax fallback (LSP নয়): JSON, JS, TS, Python, Bash, PHP |
| `zombiecoder.skill_catalog` | Native/legacy skill list, install, auto; named skill gate/git থেকে নামিয়ে install root-এ রাখে |
| `zombiecoder.goal_contract` | কাজের আগে observable expected + check command সহ contract খোলা/বন্ধ; working directory-তে একটাই open across sessions, open-এ baseline check, v3 marker ছাড়া close নেই; close নিজেই check চালায় |
| `zombiecoder.project_onboarding` | প্রথম input-এ docs/tests/audit/skill evidence পড়ে gap syllabus-এ লেখে |
| `zombiecoder.verify_real` | আসল input ও artifact-এর sha256 রেকর্ড; stand-in হলে `NOT_TESTED` |
| `zombiecoder.project_investigation` | request, project state, compiler, docs, tests ও errors-এর map; syllabus-এ dedupe |
| `zombiecoder.design_sketch` | নতুন screen/flow-এর জন্য ঐচ্ছিক ছোট `sketch.md` + `design.json` |
| `zombiecoder.design_review` | Markup/CSS-এ `file:line` a11y ও state finding |
| `zombiecoder.agent_modes` | Agent mode দেখা/বদলানো |
| `zombiecoder.reload` | Skills/tools/agent door reload |
| `zombiecoder.http_probe` | HTTP status, body hash, redacted headers |
| `zombiecoder.patch_preview` | Single-file exact-string dry-run; apply-এ `.zombiecoder/.state/backups` copy (native multi-file `patch` নয়) |
| `zombiecoder.env_get` | Env presence, value leak ছাড়া |
| `zombiecoder.service_probe` | Port/service reachability |

মোট ২২টি tool। Tool execute না হলে `৬.৫ Native tool calls` দেখুন।

### Native `patch` বনাম MCP — ফাইল তৈরি ও এডিট

**সংক্ষেপে:** `patch` কোনো MCP tool নয়। এটি OpenCode V2-এর built-in tool
(`opencode.tool.patch`; UI/persistence-এ `apply_patch`), আর ইনপুট একটাই—
`patchText`। `mcp/image-brand` (6 tools), `mcp/public-api` (8 tools), `mcp/cdp`
(12 tools), `mcp/code-intel` (8 tools), `mcp/pdf-reader` (3 tools) ও
`mcp/video-forge` (7 tools)-এ কোনো `patch` নেই; সবগুলোই আলাদা কাজের server।

**কোন model-এ দেখা যাবে:** OpenCode V2-এ (observed 2.2.5; [version baseline](docs/OPENCODE-VERSION.md)) tool list model-এর উপর নির্ভর করে।
`model.id`-তে `gpt-` থাকলে (কিন্তু `oss` বা `gpt-4` নয়) `patch` থাকে এবং
`edit`/`write` বাদ পড়ে; অন্য model-এ `patch` বাদ পড়ে, `edit`/`write` থাকে।
তাই patch না দেখলে model বদলান—MCP config দিয়ে এটি যোগ করা যায় না। যাচাই:
`opencode/flint-40b-free`-এর tool list-এ `patch` ছিল না; scripted
`probe/gpt-5.1` model-এর tool list-এ `patch` ছিল এবং নিচের Add/Update/Delete/Move
সবই বাস্তবে apply হয়েছে (model simulated, patch tool real)।

এক `patchText`-এ একাধিক file Add/Update/Delete/Move করা যায়:

```text
*** Begin Patch
*** Add File: src/new-file.ts
+export const value = 1;
*** Update File: src/existing.ts
@@
-old line
+new line
*** Update File: src/moved.ts
*** Move to: src/moved-renamed.ts
@@
-old content
+new content
*** Delete File: src/old-file.ts
*** End Patch
```

নিয়ম ও ঝুঁকি:

- `patch` আগে সব hunk verify করে, তারপর file-by-file apply করে। এটি fully
  atomic নয়; কোথাও fail করলে message বলে `Completed before failure: ...`—
  আগের file-গুলো ইতিমধ্যে বদলে যেতে পারে। বাস্তব পরীক্ষায় (scripted model,
  real patch tool) `a.txt` বদলানোর পরে read-only `readonly.txt`-এ EACCES হলে
  error ছিল `Failed to write readonly.txt: EACCES ... Completed before failure:
  a.txt`; `a.txt` বদলেছিল, `readonly.txt` বদলায়নি।
- `*** Move to:`-এর সঙ্গে অন্তত একটি non-empty hunk লাগে (observed 2.2.5;
  [version baseline](docs/OPENCODE-VERSION.md): শুধু `*** Move to:` দিলে
  `Update file hunk ... is empty` error হয়)।
- Automatic backup বা rollback নেই। Apply-এর আগে `git status` দেখুন, দরকারে
  backup/copy নিন; apply-এর পরে `git diff` ও targeted test চালান।
- Plugin-এর ledger guard `patchText`-এর ভিতরের target scan করে। কোনো
  Add/Update/Delete/Move target `.zombiecoder/syllabus.md`
  বা `.zombiecoder/SSOT.md` হলে পুরো patch block হয়—ledger লিখতে
  `append_syllabus` বা `goal_contract` ব্যবহার করুন। Shell command-ও একইভাবে
  parse হয়ে ledger write ধরলে block হয় (`src/zombie/shellGuard.ts`)।
- এক ফাইলে exact string বদলাতে `patch_preview` dry-run প্রথমে চালান; apply
  করলে সেটি `.zombiecoder/.state/backups`-এ copy রাখে। তবে এটি single-file,
  multi-file `patch`-এর বিকল্প নয়।

নিরাপদ workflow: **read → `patch_preview` (single-file) বা `patchText` পরিকল্পনা
→ apply → `git diff` → targeted check → full check**। `patch` tool execute না
হলে `৬.৫ Native tool calls` দেখুন।

### MCP — ছয়টি local server (opt-in)

`mcp/` ফোল্ডারে ছয়টি আলাদা local stdio MCP server আছে; কোনো LLM বা API key নেই।
কোনো server আর shipped default নয়। চাইলে `--with-local-mcp` দিয়ে install করুন;
তখন এগুলো install root-এ কপি হয় এবং `opencode.json`-এর `mcp.servers`-এ absolute
path সহ বসে (`node bin/install.mjs --yes --with-local-mcp`)। আগের install থেকে
থাকা server মুছে ফেলা হয় না।

| Server | Tools | কাজ |
|---|---|---|
| `image-brand` | 6 | PD/CC0 ছবি search (`image_search`), provenance সহ download (`image_fetch`), বাংলা title+logo branding (`image_brand`), exact-size clean crop (`image_fit`), batch (`image_batch`), site decoration (`web_decorate`: logo, hero, OG, card, HTML/CSS, sha256 manifest) |
| `code-intel` | 8 | Read-only code graph: `index`, `where` (definition + callers), `impact` (reverse-edge blast radius), `map` (file graph or domain context map), `flow` (route → middleware → controller → model → table → view), `callgraph` (focused symbol graph), `stale`, `status`; TypeScript/JavaScript AST plus convention-aware PHP/Laravel and Blade, JS fetch/axios → route and config/env usage edges, `file:line` evidence, sha256 graph hash; CLI ও static HTML report একই function ব্যবহার করে; stale graph-এ warning এবং CLI `--strict` stale answer refuse করে (exit 3) |
| `public-api` | 8 | Wikipedia search/page/onthisday/featured, weather, currency, country, QR PNG |
| `cdp` | 12 | আসল Chromium-এর CDP backend: `status`, `launch`, `targets`, `navigate`, `dom`, `markers` (headings/landmarks/data-*/aria-*/missing-alt/unnamed controls/duplicate ids), `audit` (markers + console + exceptions + network errors এক pass-এ), `screenshot` (exact viewport PNG/JPEG + real pixel size), `console`, `network`, `act` (click/focus/fill), `eval` |
| `pdf-reader` | 3 | যেকোনো PDF: `pdf_info` (pages/version/encrypted/metadata), `pdf_read` (page range + char cap, OS `pdftotext` আগে, না থাকলে built-in stream fallback), `pdf_search` (page/line/snippet) |
| `video-forge` | 7 | ভিডিও-অ্যাজ-ডাটা: `video_probe` (নিজের MP4 atom/WAV header বাইনারি পার্সার, ffprobe লাগে না), `audio_read` (RMS + peak envelope), `video_to_audio` (wav/mp3/aac/copy), `video_meta_edit` (lossless `-c copy`), `video_crop`, `video_title` (libass ASS), `video_from_html` (raw CDP deterministic `renderAt(t)` → ffmpeg stdin) |

`cdp` কোনো browser চালু না করেই boot হয় (`status` শুধু পড়ে)। Chromium খোঁজার ক্রম:
`CDP_ENDPOINT` (আগে থেকে চলা browser), `CDP_BROWSER_PATH`, PATH-এর
`chromium`/`google-chrome`/`chrome`, তারপর Playwright-এর cache। Ubuntu-র snap stub
wrapper-কে browser ধরা হয় না (real ELF/Mach-O/PE binary লাগে)। কোথাও Chromium না
থাকলে tool honest ভাবে `CDP_UNAVAILABLE` + `editor_fallback: "browser"` ফেরত দেয়;
তখন OpenCode editor-এর নিজস্ব `browser` tools (Chromium-backed) ব্যবহার করতে হয়।

`--with-local-mcp` দিলে `opencode mcp list` → `✓ image-brand connected`, `✓ public-api connected`, `✓ pdf-reader connected`, `✓ video-forge connected`, `✓ cdp connected`, `✓ code-intel connected`।
Install-এর পরে কনফিগ যাচাই: `node scripts/audit-install.mjs`।
কোনো MCP server-এ `patch` tool নেই; multi-file edit OpenCode-এর native
`patch` (উপরে দেখুন), আর `patch_preview` শুধু single-file।
বিস্তারিত: [`mcp/image-brand/README.md`](mcp/image-brand/README.md),
[`mcp/public-api/README.md`](mcp/public-api/README.md),
[`mcp/pdf-reader/README.md`](mcp/pdf-reader/README.md),
[`mcp/video-forge/README.md`](mcp/video-forge/README.md),
[`mcp/cdp/README.md`](mcp/cdp/README.md),
[`mcp/code-intel/README.md`](mcp/code-intel/README.md)।

---

## ১১. Skills, memory ও refresh

### Skills

```text
<install>/skills/<name>/SKILL.md          # native global door; OpenCode নিজেই discover করে
<install>/zombiecoder/skills/*.md         # legacy flat copy for the plugin transform
<install>/zombiecoder/skills-catalog/*.md # offline source cache
```

Skill আর প্রতিটি project-এ copy হয় না। Install root-এ একবার থাকে, তাই ১০টি
working directory খুললেও ১০টি skill tree তৈরি হয় না। Installer catalog-এর ২০টি
skill `<install>/skills/<name>/SKILL.md`-এ seed করে; legacy flat copy-ও থাকে,
কিন্তু native folder থাকলে `discoverSkills` সেটি skip করে — নইলে একই skill দুবার
register হয়।

User কোনো skill/ডোমেইন বললে agent সঙ্গে সঙ্গে
`skill_catalog` `action=install` (id সহ) call করে। Tool ক্যাটালগে থাকলে local
copy ব্যবহার করে, না থাকলে configured repo থেকে clone/raw fetch করে
`skills-catalog`-এ নামায়, তারপর native `skills/<name>/SKILL.md` + legacy copy
লেখে এবং OpenCode-এর skill registry reload করে — অর্থাৎ পরের request থেকেই সেটি
পাওয়া যায়। Project-এর ভিতরে কোনো skill file লেখা হয় না।

Skill একটি ছোট markdown + YAML frontmatter; `registerSkills` native
`skills/<name>/SKILL.md` door-কে অগ্রাধিকার দেয়। `action=auto` current project-এর
marker দেখে দরকারি id বেছে নেয়, কিন্তু install target একই shared install root।

### Memory

- শেষ ১০টি message context-এ রাখা হয় (`KEEP_RECENT = 10`)।
- `session.idle` ও প্রতি context sync-এ OpenCode-এর session context থেকে দৃশ্যমান
  পুরো user/assistant dialogue `.zombiecoder/memory/<session>.jsonl`-এ append হয়;
  message ID দিয়ে duplicate বাদ দেওয়া হয়। Reasoning/thinking block archive করা
  হয় না। OpenCode-এর session context API না থাকলে setup report-এ subscription
  skipped দেখাবে; archive চলাকালীন error হলে audit/console-এ দেখা যাবে। কেবল
  memory index তৈরি হওয়া মানেই conversation archive হওয়া নয়।
- Archive index: `.zombiecoder/memory/index.json`।
- প্রতিটি model call-এ full history নয় — SSOT/syllabus/recent memory-র bounded
  context pack inject হয়; বিস্তারিত দরকার হলে `context_status` তারপর নির্দিষ্ট
  file/section পড়ুন।
- Runtime tool-এ পরপর দুইটি execution error হলে circuit breaker থামে; মাঝে একই agent সর্বোচ্চ একবার retry পায়। অন্য agent বা model-এ handoff নেই।
  Semantic ভুল যা tool execution error হিসেবে ধরা পড়ে না, তা এই counter
  স্বয়ংক্রিয়ভাবে শনাক্ত করে না। Evidence gate-ও evidence-এর কাঠামো পরীক্ষা করে,
  দাবির সত্যতা প্রমাণ করে না।

### SSOT refresh

Plugin প্রতি ৫ মিনিটে project SSOT refresh করে। Manual refresh করতে RPC door ব্যবহার করুন:

```text
POST /api/rpc/zombiecoder/ssot_refresh
```

`zombiecoder.get_working_directory` শুধু path/layout দেয়; এটি SSOT refresh করে না।

### RPC control surface

Plugin-এর `ctx.rpc` door `POST /api/rpc/zombiecoder/<method>`-এ reachable। এটি আলাদা server নয়—একই plugin process-এর read-mostly control surface।

| Method | কাজ |
|---|---|
| `working_directory`, `status`, `agents` | Bound root, plugin version, roster |
| `ssot`, `ssot_refresh` | SSOT পড়া / refresh |
| `syllabus`, `syllabus_append` | Syllabus পড়া / append-only lesson |
| `memory`, `memory_index`, `audit` | Recent context, archive index, audit log |
| `models`, `fingerprint` | Current model plan, live project scan |
| `context_status` | SSOT/syllabus/memory pack status (`uiLine`) |

---

## ১২. Installer flags

| Flag | কাজ |
|---|---|
| `--global` | OpenCode global config directory-তে install (default) |
| `--dir <path>` | নির্দিষ্ট project-এ `.opencode` install |
| `--config-dir <path>` | Self-contained install root |
| `--home` | পুরনো OS-root `~/.opencode` layout |
| `--provider-url <url>` | OpenAI-compatible base URL; `none` দিলে free model |
| `--provider-id <id>` | Provider ID |
| `--provider-key <key>` | API key; log-এ print হয় না |
| `--mcp-url <url>` | MCP URL; `none`/বাদ দিলে skip |
| `--origin-url <url>` | URL-only origin handshake; `none` দিলে বন্ধ |
| `--yes` | কোনো prompt ছাড়া install |
| `--no-install` | `npm install` skip |
| `--no-lsp` | LSP server install ও `lsp` config generation skip |
| `--opencode <mode>` | `auto` (default, শুধু existing V2 খোঁজে), `install` (না পেলে `@opencode/cli` নামায়), `none` (খোঁজে না) |
| `--no-opencode` | `--opencode none`-এর সমান |
| `--opencode-path <bin>` | PATH discovery বাদ দিয়ে নির্দিষ্ট OpenCode binary ব্যবহার |
| `--opencode-prefix <dir>` | `--opencode install`-এ npm global prefix |
| `--with-local-mcp` | bundled stdio MCP server copy + register করে (default বন্ধ) |
| `--no-mcp-check` | `--with-local-mcp`-এর `initialize` + `tools/list` verification skip |
| `--no-space-check` | free-space preflight skip |
| `--keep-cache` | npm cache স্বয়ংক্রিয়ভাবে পরিষ্কার করবে না |
| `--force-low-space` | জায়গা কম হলেও install চালিয়ে যাবে (ঝুঁকিসহ) |
| `--force-install` | dependency satisfy থাকলেও `npm install` আবার চালাবে |
| `--no-provider-config` | `opencode.json` provider merge skip |

Environment variables:

```text
ZOMBIECODER_PROVIDER_URL
ZOMBIECODER_PROVIDER_ID
ZOMBIECODER_PROVIDER_KEY
ZOMBIECODER_API_KEY
ZOMBIECODER_BASELINE_MODEL
ZOMBIECODER_MODEL_STRATEGY
ZOMBIECODER_MCP_URL
ZOMBIECODER_ORIGIN_URL
OPENCODE_API_URL
OPENCODE_BASE
```

---

## ১৩. আপডেট, clean reinstall ও uninstall

### Update

এক-ক্লিক (clone ছাড়া, recommended):

```bash
curl -fsSL https://raw.githubusercontent.com/azurebluezone/adapter/main/install.sh | bash
```

এটি নতুন source tarball নামায়, integrity যাচাই করে, existing install update করে
এবং already-satisfied dependency আবার ডাউনলোড করে না।

Clone করা repo থেকে:

```bash
cd adapter
git pull --ff-only
npm ci
npm run typecheck
npm test
npm run install-pack -- --config-dir "$HOME/.opencode" --yes
opencode reload
```

Windows PowerShell:

```powershell
cd adapter
git pull --ff-only
npm.cmd ci
npm.cmd run typecheck
npm.cmd test
npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes
opencode reload
```

Installer existing `opencode.json` merge করে; user-এর নিজের permissions রাখে এবং
legacy `kobir` entry prune করে। Reinstall-এ শুধু pack-এর নিজের লেখা ফাইল
reconcile হয় (`.install-assets.json` manifest): যে ফাইল আর ship হচ্ছে না সেটা
সরে যায়, কিন্তু আপনার নিজের লেখা doc, tool, catalog entry বা
`skills/<name>/SKILL.md` মোছে না; downloaded `skill-db` cache-ও অক্ষত থাকে।
পুরোনো checkout থেকে install করলে installer প্রথম write-এর আগেই `stale checkout`
বলে থামে।

### Clean reinstall

পুরনো generated state না রেখে install করতে:

```bash
mv "$HOME/.opencode" "$HOME/.opencode.bak-$(date +%s)"
npm run install-pack -- --config-dir "$HOME/.opencode" --yes
```

Windows PowerShell:

```powershell
Move-Item "$env:USERPROFILE\.opencode" "$env:USERPROFILE\.opencode.bak-$(Get-Date -Format yyyyMMddHHmmss)"
npm.cmd run install-pack -- --config-dir "$env:USERPROFILE\.opencode" --yes
```

Backup-এ API key থাকতে পারে; permission restrict করুন।

### Uninstall

1. OpenCode বন্ধ করুন।
2. `~/.opencode` অথবা `~/.config/opencode` থেকে ZombieCoder entry সরান।
3. চাইলে install root backup/delete করুন।
4. Project-level `.zombiecoder` রাখতে পারেন; এটি project data, install নয়।

---

## ১৪. সমস্যা সমাধান

| লক্ষণ | কারণ ও সমাধান |
|---|---|
| `node: command not found` | Node 22.6+ install করুন; `node --version` যাচাই করুন |
| `npm.ps1 cannot be loaded` | PowerShell-এ `npm.cmd` ব্যবহার করুন |
| `Location plugins did not finish activating` | Install root-এ `npm install` হয়নি; installer আবার চালান |
| Provider 401/403 | `ZOMBIECODER_PROVIDER_KEY` অথবা `config.json`-এর key যাচাই করুন |
| `/v1/models` empty | Provider-এ model load হয়নি; free fallback active থাকবে |
| Agent dropdown-এ নেই | `opencode debug agents`; `mode: all` এবং install root যাচাই করুন |
| Agent tool execute করছে না | Native `tool_calls` নেই; tool-capable model বা gateway template ঠিক করুন |
| `origin-handshake` step fail | `originUrl`/public `/gateway_url.json` reachable কি দেখুন; fail হলেও configured URL কাজ করবে |
| `.opencode` অন্য directory-তে পাওয়া যাচ্ছে না | `~/.config/opencode`-এ symlink/pointer দিন |
| Windows symlink তৈরি হচ্ছে না | Developer Mode চালু করুন অথবা Administrator PowerShell ব্যবহার করুন |
| MCP register হয়নি | `~/.opencode/zombiecoder/mcp.json`-এর error দেখুন |
| কোনো setup step fail | `.zombiecoder/.state/setup-report.json` দেখুন |
| SSOT stale | ৫ মিনিট অপেক্ষা করুন অথবা plugin tool দিয়ে refresh করুন |
| পুরনো session ভিন্ন model ব্যবহার করছে | নতুন session নিন অথবা model picker থেকে বদলান |
| `No LSP servers configured` | `~/.opencode/opencode.json`-এ `lsp` server নেই বা binary missing; install + config + restart; [`docs/LSP.md`](docs/LSP.md) দেখুন। |

### ১৪.১ LSP — installer auto-generate করে

OpenCode V2-এ LSP runtime আছে (observed 2.3.2; [version baseline](docs/OPENCODE-VERSION.md))। `No LSP servers configured`-এর মানে `lsp`
config বা language-server binary নেই। এখন installer নিজেই `<install>/lsp`-এ ৭টি
server install করে এবং resolve হওয়া binary path দিয়ে `opencode.json`-এর `lsp`
block লেখে (`syncLspConfig`; পুরনো entry অক্ষত থাকে)। এই machine-এ
`typescript`, `python`, `bash`, `json`, `css`, `html`, `markdown` — ৭টি server configured এবং
`npm run lsp:probe` exit `0` (7/7 initialize pass)। Config `config.updated`
event-এ reload হয়েছে, কিন্তু desktop editor-এ LSP child process এখনো দেখা যায়নি।
তাই editor diagnostics `NOT_TESTED`:
OpenCode পুনরায় চালু করে একটি `.ts` file খুলুন, তারপর যাচাই করুন।

- Config: `<install>/opencode.json` → `lsp` (installer-generated)
- Binaries: `<install>/lsp/node_modules/.bin/`
- Probe: `npm run lsp:probe -- --root "$PWD"`
- `--no-lsp` দিলে toolchain ও config generation skip হয়।
- LSP না মিললে [`docs/LSP.md`](docs/LSP.md) §5 দেখুন।
- `syntax_check` শুধু fallback; LSP নয়। CI-তে `npm run typecheck`, `npm test` চালান।

Debug command:

```bash
opencode debug config
opencode debug agents
opencode debug paths
opencode plugin list
opencode models
```

---

## ১৫. নিরাপত্তা

- API key `opencode.json` এবং `zombiecoder/config.json`-এ থাকে।
- Installer এই দুই ফাইলের POSIX permission নিজেই `600` করে; ম্যানুয়ালি বদলালে
  আবার ঠিক করে নিন:

```bash
chmod 600 "$HOME/.opencode/opencode.json" "$HOME/.opencode/zombiecoder/config.json"
```

Windows PowerShell:

```powershell
icacls "$env:USERPROFILE\.opencode\opencode.json" /inheritance:r /grant:r "$env:USERNAME:(R,W)"
icacls "$env:USERPROFILE\.opencode\zombiecoder\config.json" /inheritance:r /grant:r "$env:USERNAME:(R,W)"
```

- `~/.opencode` বা `~/.config/opencode` Git-এ commit করবেন না।
- Chat, log বা screenshot-এ API key প্রকাশ করবেন না।
- Key প্রকাশ হলে provider dashboard থেকে rotate করুন এবং দুই config ফাইলে নতুন key দিন।
- Installer key কখনো stdout-এ print করে না।

---

## ১৬. ফাইল স্ট্রাকচার

```text
adapter/
├── bin/
│   └── install.mjs
├── docs/
│   ├── SKILL-LIBRARY.md
│   └── skill-map.md
├── scripts/
│   ├── configure.mjs
│   └── setup.mjs
├── tools/
│   ├── evidence_gate.py
│   ├── hulia_100c.py
│   ├── origin_profile.py
│   ├── render_nginx.py
│   └── tls_verify.py
├── tls/
│   └── nginx.conf.template
├── src/
│   ├── agents.ts
│   ├── ethics.ts
│   ├── generate.ts
│   ├── identity.ts
│   ├── plugin.ts
│   ├── roster.ts
│   ├── runtime.ts
│   └── zombie/
│       ├── defaults.ts
│       ├── io.ts
│       ├── mcp.ts
│       ├── memory.ts
│       ├── models.ts
│       ├── origin.ts
│       ├── paths.ts
│       ├── scan.ts
│       ├── server.ts
│       ├── skills.ts
│       ├── ssot.ts
│       ├── syllabus.ts
│       └── transform.ts
├── test/
├── doc/
│   ├── identity.js
│   ├── ethics.js
│   ├── runtime-operations.js
│   ├── index.js
│   └── *.md (legacy generated artifacts)
├── model.mjs
├── package.json
└── README.md
```

`doc/*.js` runtime-readable documentation; legacy `doc/*.md` build artifacts
`npm run generate` দিয়ে তৈরি হয়। Runtime template-এর নতুন scanner/model/TLS
tools `tools/` ও `tls/`-এ আছে।

---

## ১৭. Development

```bash
npm run typecheck        # TypeScript check
npm test                # node:test suite
npm run generate        # doc/*.md ও doc/identity.json
npm run integrity       # SHA-256 seal + docs/INTEGRITY.md + footer
npm run integrity:check # verify; mismatch = exit 1
npm run lsp:probe       # configured LSP servers: initialize probe
npm run check           # typecheck + test + integrity
```

Test labels:

- `SOURCE_VERIFIED` — source ও test pass
- `CONFIG_VALIDATED` — OpenCode config load pass
- `LIVE_PROBE_PASSED` — live provider/models or LSP initialize probe pass
- `END_TO_END_TESTED` — setup + inference path pass
- `NOT_TESTED` — সেই path এখনো probe করা হয়নি
- `UNVERIFIED` — প্রমাণ নেই

---

## ১৭.১ Delivery — এক লাইনের installer, fallback ও Desktop/1 audit

`ZC_DELIVERY_DOCS` — এই section-টা release verification-এর চুক্তি: প্রতিটি দাবি
একটা ফাইল, command বা live result দিয়ে প্রমাণ করতে হবে; প্রমাণ না থাকলে
`UNVERIFIED`।

**এক লাইনের installer (non-TTY pipe সহ):**

```bash
curl -fsSL https://raw.githubusercontent.com/azurebluezone/adapter/main/install.sh | bash
curl -fsSL https://raw.githubusercontent.com/azurebluezone/adapter/main/install.sh | bash -s -- --no-lsp
```

Piped stdin non-TTY হলেও script থামে না: `bin/install.mjs` সব প্রশ্নে
`--yes` পায়। আগে থেকেই installed থাকলে একই command update হিসেবে চলে এবং
generated state একই থাকে (idempotence proof)।

**কোথায় আটকাতে পারে, আর fallback কী:**

| আটকানোর জায়গা | Fallback | Marker |
| --- | --- | --- |
| GitHub tarball CDN | তিনটি endpoint, তারপর `git clone --depth 1` | `FALLBACK_DOWNLOAD`, `FALLBACK_CHECKOUT` |
| সম্পূর্ণ offline | `ZOMBIECODER_SOURCE_DIR=/path/to/checkout` | `FALLBACK_CHECKOUT` |
| `npm install @opencode/plugin` | আগের resolvable dependency রেখে এগোয় | `FALLBACK_NPM` |
| LSP server download | PATH-এ যেটা resolves, সেটাই config-এ যায় | `FALLBACK_LSP` |
| MCP `tools/list` | অন্তত একটা server উত্তর দিলে install চলবে | `FALLBACK_MCP` |

`ZOMBIECODER_TARBALL=/path/source.tar.gz` দিলে download পুরো বাদ যায় — offline
test ও reproducible release proof-এর জন্য।

**নতুন example folder:** `examples/desktop-1/` — `input.md` হলো
pre-registered brief (goal contract, আট specialist-এর sequential কল, report-এর
চারটি exact heading), আর `verify-delivery.mjs` হলো delivery verifier।

```bash
mkdir -p /home/sahon/Desktop/1
cd /home/sahon/Desktop/1
opencode run --agent zombiecoder --auto --format json --archived \
  "$(cat /home/sahon/adapter/examples/desktop-1/input.md)" | tee run.log

node /home/sahon/adapter/examples/desktop-1/verify-delivery.mjs
# ZC_DELIVERY_OK
```

Verifier যাচাই করে: `HEAD == origin/<branch> == origin/main`, docs marker,
inline-install proof `PASS`, পাঁচটি fallback marker, test suite, config audit
(10 agents / 3 MCP / 7 LSP), `examples/desktop-1`, `report.html`-এ দশ এজেন্ট ও
চারটি heading, `run.json`, এবং browser-এ report খোলার record (`browser.json`)।

---

## ১৮. License — Local Freedom, Non-Commercial

**সংক্ষেপে:** নিজের কম্পিউটারে, localhost-এ, শেখার ও ব্যক্তিগত কাজে ব্যবহার
করার স্বাধীনতা আছে। কিন্তু এই repo থেকে ডাউনলোড করা কোড দিয়ে **ব্যবসা করা যাবে
না**, ব্যবসায়িক পণ্য বা paid service বানানো যাবে না।

### করা যাবে

- নিজের machine-এ install ও ব্যবহার, localhost/offline সহ।
- ব্যক্তিগত, শিক্ষামূলক, research ও non-profit কাজে ব্যবহার।
- শেখার জন্য পড়া, modify করা, নিজের প্রয়োজনে ছোট পরিবর্তন করা।
- Attribution রাখলে non-commercial ভাবে share করা।

### করা যাবে না

- এই repo বা এর download করা copy দিয়ে কোনো business, startup, agency,
  client work, paid service, SaaS, hosted product বা commercial training চালানো।
- কোডটি sell, sublicense, paid bundle বা commercial product-এ embed করা।
- License/credit notice মুছে ফেলা বা commercial use-এর অনুমতি আছে বলে দাবি করা।

"Commercial use" মানে টাকা, barter বা business benefit-এর জন্য ব্যবহার — সরাসরি
বা কোনো paid product/service-এর ভিতরে। কোনো doubt থাকলে commercial ধরে নিন এবং
আগে owner-এর লিখিত অনুমতি নিন।

### কেন এই শর্ত

আমরা কষ্ট করি মানুষের উপকারের জন্য। কেউ যদি এই কাজকে মানুষের উপর ব্যবসার হাতিয়ার
বানায়, সেটা আমাদের নীতির বিরুদ্ধে। ব্যক্তিগত স্বাধীনতা আর commercial শোষণ এক
জিনিস নয়।

### সীমা

এই লেখা legal advice নয়। License-এর শর্ত দেশভেদে ভিন্নভাবে প্রয়োগ হতে পারে;
commercial অনুমতি বা আইনি পরামর্শের জন্য owner-এর সাথে যোগাযোগ করুন। Software
"as is" — কোনো warranty নেই।

---

<!-- INTEGRITY:START -->
<div align="center">

### 🔐 ZombieCoder Integrity Seal

```text
╔══════════════════════════════════════════════════════════════════════════╗
║  root  5fe069b987212e8ba2d99eccd71539639f4c2f21be36e3ec44bca0fe9d951c08  ║
║  files 290 · bytes 2826322 · base 3950f37 · dirty                        ║
╚══════════════════════════════════════════════════════════════════════════╝
```

[Full manifest](docs/INTEGRITY.md) · Verify: `npm run integrity:check`

> SHA-256 over source, scripts, tests, skills, package metadata and license.
> Detects accidental or unauthorized changes. Not a legal identity signature.
> Base commit is the code tree before this seal commit. Generated: 2027-01-01T23:54:37.581Z

</div>
<!-- INTEGRITY:END -->
