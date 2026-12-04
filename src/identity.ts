// ZombieCoder — Identity Specification generator
// Source of truth is THIS FILE. The markdown and identity.json are build artifacts.

import { createHash } from "node:crypto";

const F = String.fromCharCode(96, 96, 96);

export type IdCtx = {
  generatedAt: string;
  /** Product version from package.json. Never the OpenCode runtime version. */
  version: string;
  versionSource: string;
  /** Live runtime build, recorded separately so upgrades do not rewrite identity. */
  runtime: { version: string; source: string };
};

// Canonical JSON: object keys sorted, no whitespace, UTF-8. Written down because
// "canonical" without a definition cannot be verified — the audit found a stored
// checksum that no serializer could reproduce.
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const body = Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(",");
  return `{${body}}`;
}

export function identityChecksum(payload: { system_identity?: Record<string, any> }): string {
  const clone: Record<string, any> = JSON.parse(JSON.stringify(payload?.system_identity ?? {}));
  if (clone.manifest && typeof clone.manifest === "object") delete clone.manifest.checksum;
  return createHash("sha256").update(canonicalJson(clone), "utf8").digest("hex");
}

export function verifyIdentityChecksum(payload: { system_identity?: Record<string, any> }): {
  ok: boolean;
  stored: string;
  computed: string;
} {
  const stored = String(payload?.system_identity?.manifest?.checksum ?? "");
  const computed = identityChecksum(payload);
  return { ok: stored.length > 0 && stored === computed, stored, computed };
}

export function identityPayload(ctx: IdCtx) {
  const payload = {
    system_identity: {
      name: "ZombieCoder",
      version: ctx.version,
      version_source: ctx.versionSource,
      runtime: {
        version: ctx.runtime?.version ?? "UNKNOWN",
        source: ctx.runtime?.source ?? "runtime probe unavailable",
      },
      tagline: "যেখানে কোড ও কথা বলে",
      branding: {
        owner: "Sahon Srabon",
        organization: "Developer Zone",
        address: "235 South Pirarbag, Amtala Bazar, Mirpur - 60 feet",
        location: "Dhaka, Bangladesh",
        contact: {
          phone: "+880 1323-626282",
          email: "infi@zombiecoder.my.id",
          website: "https://zombiecoder.my.id/",
        },
        license: "Local Freedom, Non-Commercial",
      },
      generated_at: ctx.generatedAt,
      manifest: {
        read_only: true,
        checksum_algorithm: "sha256",
        checksum_scope: "canonical JSON of this object, checksum field removed",
        checksum: "",
      },
    },
  };
  payload.system_identity.manifest.checksum = identityChecksum(payload);
  return payload;
}

export function renderIdentity(ctx: IdCtx): string {
  const json = JSON.stringify(identityPayload(ctx), null, 2);
  return [
    "# System Sovereignty & Identity Specification",
    "",
    "> এই ফাইল একটি build artifact। মূল সোর্স `src/identity.ts`। হাতে সম্পাদনা করলে পরের generate-এ মুছে যাবে।",
    "",
    "## ১. Immutable Metadata Core — `identity.json`",
    "",
    "প্রজেক্টের ডিজিটাল DNA একটি read-only JSON ফাইলে থাকে। প্রতিটি generate-এ ফাইলটির",
    "canonical JSON-এর `sha256` হিসাব করে `manifest.checksum`-এ লেখা হয় — অর্থাৎ দাবি নয়, যাচাইযোগ্য।",
    "",
    F + "json",
    json,
    F,
    "",
    "- `version` — এই plugin-এর নিজের version (`package.json`, source: " + ctx.versionSource + "); OpenCode runtime-এর build নয়।",
    "- `runtime.version` — generate করার সময় লাইভ server থেকে পড়া runtime build (" + (ctx.runtime?.source ?? "probe unavailable") + "); এটা informational, identity নয়।",
    "- `manifest.checksum` — এই ফাইলের নিজের digest। কেউ একটি অক্ষর বদলালে মিলবে না।",
    "- লেখার নিয়ম: atomic (temp → rename), কখনো সরাসরি overwrite নয়।",
    "",
    "## ২. Runtime Attribution",
    "",
    "OpenCode owns provider/model headers and request metadata. This plugin does not add a product watermark or provider identity header.",
    "",
    "## ৩. Identity Scope",
    "",
    "Product identity is repository metadata. It is not injected as a forced self-introduction; agents answer identity questions only when asked and use observable provider facts.",
    "",
    "## ৪. Tamper Response Protocol (নতুন)",
    "",
    "আগের সংস্করণে ছিল না — identity নষ্ট হলে এজেন্ট কী করবে তা নির্দিষ্ট নয়। এখন নির্দিষ্ট:",
    "",
    "| অবস্থা | সনাক্তকরণ | বাধ্যতামূলক আচরণ |",
    "|---|---|---|",
    "| `identity.json` নেই | ফাইল খুঁজে না পেলে | কাজ চালু রাখো, কিন্তু পরিচয়-দাবি করো না; ব্যবহারকারীকে জানাও; backup থেকে পুনর্গঠনের প্রস্তাব দাও |",
    "| checksum মিলছে না | digest পুনঃহিসাব | অবিলম্বে থামো; বদলানো ফাইলটি কোথায় রাখবি বলো; নিজে \"ঠিক করো না\" |",
    "| `name`/`owner` বদলানো | মান মেলাতে না পারলে | সেই মানকে সত্য হিসেবে ব্যবহার করো না; মূল manifest দেখাও |",
    "| runtime version বদলেছে | `runtime.version` বদলেছে, `version` নয় | runtime upgrade-এ identity version বদলাবে না; `runtime.version` আপডেট করো, `version`-এ হাত দিও না |",
    "",
    "নীতি: **পরিচয়-সংশয় মানে নীরব সংশোধন নয়, ঘোষিত বিরতি।**",
    "",
    "## ৫. সীমা",
    "",
    "- এই file descriptive repository metadata; এটি origin, ownership, বা কোনো clone-এর পরিচয় ক্রিপ্টোগ্রাফিকভাবে প্রমাণ করে না।",
    "- checksum শুধু এই metadata file-এর পরিবর্তন শনাক্ত করে; এটি legal signature বা anti-clone control নয়।",
    "- API key, token, password বা private endpoint এখানে রাখা যাবে না।",
    "",
    "## ৬. Runtime Model & Agent Identity",
    "",
    "দুইটি পরিচয় এক request-এ মেলে, কিন্তু মেশানো যায় না:",
    "",
    "| স্তর | মালিক | বদলায় কি? |",
    "|---|---|---|",
    "| Agent identity | selected OpenCode agent | task অনুযায়ী role বদলায় |",
    "| Model/provider ref | OpenCode runtime | হ্যাঁ — session অনুযায়ী; আমরা rename করি না |",
    "",
    "Runner-এর free/local অবস্থা model-কে পরিচয় দিতে বাধ্য করার জন্য নয়; প্রাসঙ্গিক হলে প্রমাণসহ জানাতে হবে:",
    "",
    "- `free` — শুধু live catalog-এ cost `0/0` দেখলে।",
    "- `local` — শুধু provider-এর baseURL loopback/private হলে (অথবা provider id সুস্পষ্ট local server হলে)।",
    "- `custom` / `remote` / `unknown` — free/local দাবি নেই।",
    "- OpenCode-এর `providerID`/`modelID` ও `opencode.json` অপরিবর্তিত থাকে; plugin কোনো watermark header যোগ করে না।",
  ].join("\n");
}
