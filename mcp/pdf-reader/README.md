# pdf-reader MCP

যেকোনো PDF ফাইল পড়ার হালকা stdio MCP server (`server.mjs`, শূন্য npm dependency)।
মূল কাজ দুটো: metadata আর টেক্সট। ডিফল্ট পথ **OS-native poppler** (`pdfinfo`,
`pdftotext`) — মেশিনে না থাকলে `node:zlib` আর ছোট built-in stream parser দিয়ে
সাধারণ PDF পড়ে ফেলে, তাই টুলটা সম্পূর্ণ অন্ধকারে পড়ে না।

## Tools (৩টি)

| Tool | কী দেয় |
|---|---|
| `pdf_info` | page count, PDF version, encrypted flag, title/author/producer metadata |
| `pdf_read` | page-by-page text; `pages` দিয়ে `1-3,5` বা `all`, `max_chars` ক্যাপ |
| `pdf_search` | page/line/column সহ match আর snippet |

## উদাহরণ

```jsonc
{ "path": "report.pdf", "pages": "1-2", "max_chars": 8000 }
{ "path": "report.pdf", "query": "invoice", "max_results": 20 }
```

## চালানো

```bash
node mcp/pdf-reader/server.mjs       # stdio MCP
node mcp/pdf-reader/selfcheck.mjs    # real PDF fixture দিয়ে সব tool যাচাই
node --test mcp/pdf-reader/test/*.test.mjs
```

## ডিজাইন সীমা

- `pdftotext`/`pdfinfo` পাওয়া গেলে সেটাই backend; না পেলে built-in parser শুধু
  uncompressed/FlateDecode content stream থেকে সাধারণ `Tj`/`TJ` টেক্সট বের করে
  (scanned/image PDF বা জটিল CID ফন্টে টেক্সট নাও আসতে পারে — `backend` ফিল্ডে
  সত্যিটা বলা থাকে)।
- `PDFTOTEXT_PATH` / `PDFINFO_PATH` env দিয়ে OS বাইনারির পথ override করা যায়।
- কোনো নেটওয়ার্ক বা API key লাগে না; সব পড়া লোকাল ফাইল থেকে।
