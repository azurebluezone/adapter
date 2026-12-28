#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../shared/client.mjs";
import { hasFfmpeg, makeMediaFixture } from "./fixtures.mjs";

if (!hasFfmpeg()) {
  console.log("video-forge selfcheck skipped: ffmpeg not installed");
  process.exit(0);
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "video-forge-selfcheck-"));
const source = makeMediaFixture(path.join(dir, "sample.mp4"));
const client = await startServer(path.join(import.meta.dirname, "server.mjs"), { timeoutMs: 120_000 });
let failures = 0;
const checks = [
  ["video_probe", { path: source }, (r) => assert.equal(r.container, "mp4")],
  ["audio_read", { path: source, peaks: 8 }, (r) => assert.equal(r.peaks.length, 8)],
  ["video_to_audio", { input: source, output: path.join(dir, "audio.wav"), format: "wav" }, (r) => assert.ok(r.bytes > 100)],
  ["video_meta_edit", { input: source, output: path.join(dir, "meta.mp4"), title: "Selfcheck" }, (r) => assert.equal(r.metadata.title, "Selfcheck")],
  ["video_crop", { input: source, output: path.join(dir, "crop.mp4"), width: 80, height: 60 }, (r) => assert.equal(r.width, 80)],
  ["video_title", { input: source, output: path.join(dir, "title.mp4"), text: "Selfcheck" }, (r) => assert.ok(r.bytes > 100)],
];
try {
  const init = await client.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "video-forge-selfcheck", version: "1" },
  });
  assert.equal(init.serverInfo.name, "video-forge");
  const list = await client.request("tools/list", {});
  assert.equal(list.tools.length, 7);
  for (const [name, args, check] of checks) {
    try {
      check(await client.callTool(name, args));
      console.log(`ok   ${name}`);
    } catch (error) {
      failures += 1;
      console.log(`FAIL ${name}: ${error?.message ?? error}`);
    }
  }
} finally {
  await client.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

if (failures > 0) {
  console.log(`tools=7 live=FAIL failures=${failures}`);
  process.exit(1);
}
console.log("tools=7 live=ok");
