import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer } from "../../shared/client.mjs";
import { discoverBrowser } from "../../cdp/server.mjs";
import { TOOLS } from "../server.mjs";
import { HTML_SCENE, hasFfmpeg, makeMediaFixture } from "../fixtures.mjs";

const HAS_FFMPEG = hasFfmpeg();
const HAS_BROWSER = Boolean(discoverBrowser());

async function openClient() {
  const client = await startServer(path.join(import.meta.dirname, "..", "server.mjs"), { timeoutMs: 120_000 });
  const init = await client.request("initialize", {
    protocolVersion: "2024-11-05",
    capabilities: {},
    clientInfo: { name: "video-forge-test", version: "1" },
  });
  return { client, init };
}

test("exposes seven unique tools with object schemas", () => {
  const names = TOOLS.map((tool) => tool.name);
  assert.deepEqual(names, [
    "video_probe",
    "video_to_audio",
    "audio_read",
    "video_meta_edit",
    "video_crop",
    "video_title",
    "video_from_html",
  ]);
  assert.equal(new Set(names).size, names.length);
  for (const tool of TOOLS) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.ok(tool.description.length > 30, `${tool.name} description`);
  }
});

test("stdio MCP probes binary, reads audio and edits media with OS ffmpeg", { skip: !HAS_FFMPEG ? "ffmpeg not installed" : false }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "video-forge-test-"));
  const source = makeMediaFixture(path.join(dir, "sample.mp4"));
  const { client, init } = await openClient();
  try {
    assert.equal(init.serverInfo.name, "video-forge");
    const list = await client.request("tools/list", {});
    assert.equal(list.tools.length, 7);

    const probe = await client.callTool("video_probe", { path: source });
    assert.equal(probe.ok, true);
    assert.equal(probe.container, "mp4");
    assert.ok(probe.binary.header_hex.length >= 16);
    const atoms = probe.binary.top_level_atoms.map((atom) => atom.type);
    assert.ok(atoms.includes("ftyp"), `atoms=${atoms.join(",")}`);
    assert.ok(atoms.includes("moov"), `atoms=${atoms.join(",")}`);
    assert.ok(probe.duration_s >= 0.8 && probe.duration_s <= 1.3, `duration=${probe.duration_s}`);
    const videoTrack = probe.tracks.find((track) => track.handler === "vide");
    assert.equal(videoTrack.width, 160);
    assert.equal(videoTrack.height, 120);
    assert.equal(videoTrack.codec, "avc1");
    assert.ok(probe.tracks.some((track) => track.handler === "soun"));

    const audio = await client.callTool("audio_read", { path: source, peaks: 16 });
    assert.equal(audio.ok, true);
    assert.equal(audio.peaks.length, 16);
    assert.ok(audio.rms > 0.01, `rms=${audio.rms}`);
    assert.ok(audio.peak_max > 0.1, `peak=${audio.peak_max}`);

    const wav = await client.callTool("video_to_audio", { input: source, format: "wav" });
    assert.equal(wav.ok, true);
    assert.equal(wav.format, "wav");
    assert.ok(fs.statSync(wav.output).size > 100);
    const wavProbe = await client.callTool("video_probe", { path: wav.output });
    assert.equal(wavProbe.container, "wav");
    assert.ok(wavProbe.binary.wav.sample_rate > 0);
    assert.ok(wavProbe.tracks.some((track) => track.handler === "soun"));
    assert.ok(wavProbe.duration_s >= 0.8 && wavProbe.duration_s <= 1.3);

    const metaOut = path.join(dir, "meta.mp4");
    const meta = await client.callTool("video_meta_edit", {
      input: source,
      output: metaOut,
      title: "Binary Edit 123",
      artist: "Jarin",
    });
    assert.equal(meta.ok, true);
    assert.equal(meta.metadata.title, "Binary Edit 123");
    assert.equal(meta.metadata.artist, "Jarin");
    assert.ok(fs.statSync(metaOut).size > 100);

    const cropOut = path.join(dir, "crop.mp4");
    const crop = await client.callTool("video_crop", { input: source, output: cropOut, width: 80, height: 60 });
    assert.equal(crop.ok, true);
    assert.equal(crop.width, 80);
    assert.equal(crop.height, 60);
    assert.equal(crop.x, 40);
    assert.equal(crop.y, 30);
    const cropProbe = await client.callTool("video_probe", { path: cropOut });
    const croppedVideo = cropProbe.tracks.find((track) => track.handler === "vide");
    assert.equal(croppedVideo.width, 80);
    assert.equal(croppedVideo.height, 60);

    const titleOut = path.join(dir, "title.mp4");
    const title = await client.callTool("video_title", {
      input: source,
      output: titleOut,
      text: "Hello Title",
      position: "top",
    });
    assert.equal(title.ok, true);
    assert.equal(title.position, "top");
    const titleProbe = await client.callTool("video_probe", { path: titleOut });
    const titledVideo = titleProbe.tracks.find((track) => track.handler === "vide");
    assert.equal(titledVideo.width, 160);
    assert.equal(titledVideo.height, 120);
    assert.ok(titleProbe.duration_s >= 0.8 && titleProbe.duration_s <= 1.3);

    await assert.rejects(() => client.callTool("video_probe", { path: path.join(dir, "nope.mp4") }), /not found/);
  } finally {
    await client.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test(
  "video_from_html renders deterministic frames through raw CDP",
  { skip: !HAS_BROWSER ? "no Chromium/Chrome binary" : !HAS_FFMPEG ? "ffmpeg not installed" : false, timeout: 120_000 },
  async () => {
    const cacheBase = path.join(os.homedir(), ".cache", "video-forge");
    fs.mkdirSync(cacheBase, { recursive: true });
    const sceneDir = fs.mkdtempSync(path.join(cacheBase, "test-"));
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-forge-html-out-"));
    const html = path.join(sceneDir, "scene.html");
    fs.writeFileSync(html, HTML_SCENE);
    const output = path.join(outDir, "scene.mp4");
    const { client } = await openClient();
    try {
      const result = await client.callTool("video_from_html", {
        html,
        output,
        duration: 1,
        fps: 4,
        width: 320,
        height: 180,
        wait_ms: 100,
      });
      assert.equal(result.ok, true);
      assert.equal(result.cdp, true);
      assert.equal(result.renderer, "renderAt");
      assert.equal(result.frames, 4);
      assert.equal(result.width, 320);
      assert.equal(result.height, 180);
      assert.ok(result.bytes > 100);
      const probe = await client.callTool("video_probe", { path: output });
      const video = probe.tracks.find((track) => track.handler === "vide");
      assert.equal(video.width, 320);
      assert.equal(video.height, 180);
      assert.ok(probe.duration_s >= 0.7 && probe.duration_s <= 1.3, `duration=${probe.duration_s}`);
    } finally {
      await client.close();
      fs.rmSync(sceneDir, { recursive: true, force: true });
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  },
);
