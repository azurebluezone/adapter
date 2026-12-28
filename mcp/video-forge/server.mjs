#!/usr/bin/env node
/**
 * video-forge MCP server (stdio, zero npm dependencies).
 *
 * Video as data, not as a heavy pipeline:
 * - read the container binary directly (ISO-BMFF boxes, WAV RIFF header) and
 *   report real values without trusting a missing ffprobe;
 * - edit specific values (metadata tags via -c copy, crop/title via small
 *   libx264 veryfast re-encodes) with the OS-native ffmpeg binary;
 * - read audio as a compact peak envelope and extract video -> audio;
 * - render browser-based video deterministically through raw CDP (the page
 *   exposes renderAt(t), frames are piped straight into ffmpeg stdin).
 *
 * No GPU, no npm packages, no ffprobe dependency.
 */

import fs from "node:fs";
import os from "node:os";
import net from "node:net";
import http from "node:http";
import path from "node:path";
import readline from "node:readline";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { discoverBrowser } from "../cdp/server.mjs";

export const VERSION = "0.1.0";
const TOOL_TIMEOUT_MS = 30_000;
const RENDER_TIMEOUT_MS = 30_000;
const MAX_SAFE_BUFFER = 64 * 1024 * 1024;

function expandHome(value) {
  const text = String(value ?? "").trim();
  if (text === "~") return os.homedir();
  if (text.startsWith("~/")) return path.join(os.homedir(), text.slice(2));
  return text;
}

function resolveExisting(value, label = "input") {
  const text = expandHome(value);
  if (!text) throw new Error(`${label} is required`);
  const file = path.resolve(text);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    throw new Error(`${label} not found: ${file}`);
  }
  if (!stat.isFile()) throw new Error(`${label} is not a file: ${file}`);
  return { file, stat };
}

function resolveOutput(value, fallback, suffix) {
  let file;
  if (value) file = path.resolve(expandHome(value));
  else {
    const parsed = path.parse(fallback);
    file = path.join(parsed.dir, `${parsed.name}.${suffix}${parsed.ext}`);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

function findBinary(name, envKey) {
  const candidates = [];
  if (envKey && process.env[envKey]) candidates.push(process.env[envKey]);
  for (const dir of String(process.env.PATH ?? "").split(path.delimiter).filter(Boolean)) {
    candidates.push(path.join(dir, name));
  }
  candidates.push(
    path.join(os.homedir(), ".local", "bin", name),
    `/usr/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/opt/homebrew/bin/${name}`,
  );
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function findFfmpeg() {
  return findBinary("ffmpeg", "FFMPEG_PATH");
}

function requireFfmpeg() {
  const bin = findFfmpeg();
  if (!bin) throw new Error("ffmpeg not found on PATH (set FFMPEG_PATH to the OS ffmpeg binary)");
  return bin;
}

function findBrowser(explicit) {
  if (explicit) {
    const file = path.resolve(expandHome(explicit));
    if (fs.existsSync(file)) return file;
    throw new Error(`browser not found: ${file}`);
  }
  const discovered = discoverBrowser();
  if (discovered) return discovered;
  for (const candidate of ["/usr/bin/chromium", "/usr/bin/google-chrome", "/snap/bin/chromium"]) {
    try {
      if (fs.statSync(candidate).isFile()) return candidate;
    } catch {
      /* keep looking */
    }
  }
  return null;
}

function clampInt(value, min, max, fallback) {
  const number = Number.parseInt(String(value ?? ""), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function runFfmpeg(args, options = {}) {
  const ffmpeg = requireFfmpeg();
  const result = spawnSync(ffmpeg, args, {
    encoding: "utf8",
    timeout: options.timeoutMs ?? 600_000,
    maxBuffer: MAX_SAFE_BUFFER,
    cwd: options.cwd,
  });
  if (result.error) throw new Error(`ffmpeg: ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`ffmpeg exited ${result.status}: ${String(result.stderr ?? "").trim().slice(-600)}`);
  }
  return result;
}

// ---- Binary container readers -------------------------------------------------

function readBoxHeader(buf, offset, limit) {
  if (offset + 8 > limit) return null;
  let size = buf.readUInt32BE(offset);
  const type = buf.toString("latin1", offset + 4, offset + 8);
  let header = 8;
  if (size === 1) {
    if (offset + 16 > limit) return null;
    const big = buf.readBigUInt64BE(offset + 8);
    if (big > BigInt(Number.MAX_SAFE_INTEGER)) return null;
    size = Number(big);
    header = 16;
  } else if (size === 0) {
    size = limit - offset;
  }
  if (size < header || offset + size > limit) return null;
  return { type, offset, size, header, end: offset + size, payload: offset + header };
}

function childBoxes(buf, start, end) {
  const out = [];
  let offset = start;
  while (offset + 8 <= end) {
    const box = readBoxHeader(buf, offset, end);
    if (!box) break;
    out.push(box);
    offset = box.end;
  }
  return out;
}

function readRange(fd, offset, length) {
  const buffer = Buffer.alloc(Math.max(0, length));
  const read = fs.readSync(fd, buffer, 0, buffer.length, offset);
  return read === buffer.length ? buffer : buffer.subarray(0, read);
}

function fileBoxes(fd, fileSize) {
  const out = [];
  let offset = 0;
  while (offset + 8 <= fileSize) {
    const head = readRange(fd, offset, Math.min(16, fileSize - offset));
    if (head.length < 8) break;
    let size = head.readUInt32BE(0);
    const type = head.toString("latin1", 4, 8);
    let header = 8;
    if (size === 1) {
      if (head.length < 16) break;
      const big = head.readBigUInt64BE(8);
      if (big > BigInt(Number.MAX_SAFE_INTEGER)) break;
      size = Number(big);
      header = 16;
    } else if (size === 0) {
      size = fileSize - offset;
    }
    if (size < header || offset + size > fileSize) break;
    out.push({ type, offset, size, header, payload: offset + header });
    offset += size;
  }
  return out;
}

function inspectMoov(moovBuf) {
  const root = childBoxes(moovBuf, 0, moovBuf.length).find((box) => box.type === "moov");
  if (!root) return { duration_s: null, tracks: [] };
  const top = childBoxes(moovBuf, root.payload, root.end);
  let duration_s = null;
  const tracks = [];
  for (const box of top) {
    if (box.type === "mvhd") {
      try {
        const p = box.payload;
        const version = moovBuf[p];
        if (version === 1) {
          const timescale = moovBuf.readUInt32BE(p + 20);
          const duration = Number(moovBuf.readBigUInt64BE(p + 24));
          if (timescale > 0) duration_s = duration / timescale;
        } else {
          const timescale = moovBuf.readUInt32BE(p + 12);
          const duration = moovBuf.readUInt32BE(p + 16);
          if (timescale > 0) duration_s = duration / timescale;
        }
      } catch {
        /* malformed mvhd is reported as unknown */
      }
      continue;
    }
    if (box.type !== "trak") continue;
    const track = { handler: null, codec: null, width: null, height: null };
    try {
      const kids = childBoxes(moovBuf, box.payload, box.end);
      const tkhd = kids.find((kid) => kid.type === "tkhd");
      if (tkhd) {
        const p = tkhd.payload;
        const base = p + (moovBuf[p] === 1 ? 88 : 76);
        if (base + 8 <= tkhd.end) {
          const width = moovBuf.readUInt32BE(base) / 65536;
          const height = moovBuf.readUInt32BE(base + 4) / 65536;
          if (width > 0 && height > 0) {
            track.width = Math.round(width);
            track.height = Math.round(height);
          }
        }
      }
      const mdia = kids.find((kid) => kid.type === "mdia");
      if (mdia) {
        const mkids = childBoxes(moovBuf, mdia.payload, mdia.end);
        const hdlr = mkids.find((kid) => kid.type === "hdlr");
        if (hdlr && hdlr.payload + 12 <= hdlr.end) {
          track.handler = moovBuf.toString("latin1", hdlr.payload + 8, hdlr.payload + 12);
        }
        const minf = mkids.find((kid) => kid.type === "minf");
        if (minf) {
          const fkids = childBoxes(moovBuf, minf.payload, minf.end);
          const stbl = fkids.find((kid) => kid.type === "stbl");
          if (stbl) {
            const skids = childBoxes(moovBuf, stbl.payload, stbl.end);
            const stsd = skids.find((kid) => kid.type === "stsd");
            if (stsd && stsd.payload + 16 <= stsd.end) {
              const count = moovBuf.readUInt32BE(stsd.payload + 4);
              if (count > 0) track.codec = moovBuf.toString("latin1", stsd.payload + 12, stsd.payload + 16);
            }
          }
        }
      }
    } catch {
      /* keep partial track data */
    }
    if (track.handler) tracks.push(track);
  }
  return { duration_s, tracks };
}

function sniffContainer(head) {
  if (head.length >= 12 && head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WAVE") return "wav";
  if (head.length >= 4 && head.toString("latin1", 0, 4) === "OggS") return "ogg";
  if (head.length >= 4 && head.toString("latin1", 0, 4) === "fLaC") return "flac";
  if (head.length >= 4 && head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return "mkv/webm";
  if (head.length >= 3 && head.toString("latin1", 0, 3) === "ID3") return "mp3";
  if (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0) return "mp3";
  return "unknown";
}

function parseWavHead(buffer) {
  if (buffer.length < 44 || buffer.toString("latin1", 0, 4) !== "RIFF" || buffer.toString("latin1", 8, 12) !== "WAVE") return null;
  let offset = 12;
  let fmt = null;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString("latin1", offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === "fmt " && offset + 24 <= buffer.length) {
      fmt = {
        format_tag: buffer.readUInt16LE(offset + 8),
        channels: buffer.readUInt16LE(offset + 10),
        sample_rate: buffer.readUInt32LE(offset + 12),
        bits_per_sample: buffer.readUInt16LE(offset + 22),
      };
    } else if (id === "data") {
      dataSize = Math.min(size, Math.max(0, buffer.length - (offset + 8)));
    }
    offset += 8 + size + (size % 2);
  }
  if (!fmt) return null;
  const bytesPerSecond = fmt.sample_rate * fmt.channels * (fmt.bits_per_sample / 8);
  return { ...fmt, data_bytes: dataSize, duration_s: bytesPerSecond ? dataSize / bytesPerSecond : null };
}

export function ffmpegInspect(file, timeoutMs = TOOL_TIMEOUT_MS) {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return { available: false, duration_s: null, video: null, audio: null, metadata: {} };
  const result = spawnSync(ffmpeg, ["-hide_banner", "-i", file], {
    encoding: "utf8",
    timeout: timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
  });
  const text = String(result.stderr ?? "");
  const summary = { available: true, duration_s: null, video: null, audio: null, metadata: {} };
  const duration = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/);
  if (duration) {
    summary.duration_s = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3]);
  }
  const video = text.match(/Stream #0:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?:\s*Video:\s*([^\n]+)/);
  if (video) {
    const line = video[1];
    const size = line.match(/(\d{2,5})x(\d{2,5})/);
    const fps = line.match(/(\d+(?:\.\d+)?)\s*fps/);
    summary.video = {
      codec: line.split(/[,\s]/)[0],
      width: size ? Number(size[1]) : null,
      height: size ? Number(size[2]) : null,
      fps: fps ? Number(fps[1]) : null,
    };
  }
  const audio = text.match(/Stream #0:\d+(?:\[[^\]]*\])?(?:\([^)]*\))?:\s*Audio:\s*([^\n]+)/);
  if (audio) {
    const line = audio[1];
    const rate = line.match(/(\d+)\s*Hz/);
    let channels = null;
    if (/\bmono\b/i.test(line)) channels = 1;
    else if (/\bstereo\b/i.test(line)) channels = 2;
    else {
      const count = line.match(/(\d+)\s*channels/);
      if (count) channels = Number(count[1]);
    }
    summary.audio = {
      codec: line.split(/[,\s]/)[0],
      sample_rate: rate ? Number(rate[1]) : null,
      channels,
    };
  }
  for (const line of text.split(/\r?\n/)) {
    const entry = line.match(/^\s{2,}([A-Za-z0-9_]+)\s+:\s*(.+)$/);
    if (entry && /^(title|artist|album|comment|date|genre|description|encoder)$/i.test(entry[1])) {
      summary.metadata[entry[1].toLowerCase()] = entry[2].trim();
    }
  }
  return summary;
}

export function probeFile(filePath) {
  const { file, stat } = resolveExisting(filePath, "path");
  const fd = fs.openSync(file, "r");
  let head;
  let boxes = [];
  let moovInfo = { duration_s: null, tracks: [] };
  try {
    head = readRange(fd, 0, Math.min(64, stat.size));
    boxes = fileBoxes(fd, stat.size);
    const moov = boxes.find((box) => box.type === "moov");
    if (moov && moov.size <= 64 * 1024 * 1024) {
      moovInfo = inspectMoov(readRange(fd, moov.offset, moov.size));
    }
  } finally {
    fs.closeSync(fd);
  }
  const container = boxes.some((box) => box.type === "ftyp") ? "mp4" : sniffContainer(head);
  const binary = {
    header_hex: head.subarray(0, 64).toString("hex"),
    top_level_atoms: boxes.map((box) => ({ type: box.type, offset: box.offset, size: box.size })),
    moov: boxes.some((box) => box.type === "moov"),
  };
  if (container === "wav") {
    const wavFd = fs.openSync(file, "r");
    try {
      binary.wav = parseWavHead(readRange(wavFd, 0, Math.min(65_536, stat.size)));
    } finally {
      fs.closeSync(wavFd);
    }
  }
  const ff = ffmpegInspect(file);
  const tracks = moovInfo.tracks.length
    ? moovInfo.tracks
    : ff.video || ff.audio
      ? [
          {
            handler: ff.video ? "vide" : "soun",
            codec: (ff.video ?? ff.audio).codec,
            width: ff.video?.width ?? null,
            height: ff.video?.height ?? null,
          },
        ]
      : [];
  return {
    ok: true,
    path: file,
    bytes: stat.size,
    container,
    duration_s: moovInfo.duration_s ?? ff.duration_s ?? binary.wav?.duration_s ?? null,
    tracks,
    metadata: ff.metadata ?? {},
    binary,
    ffmpeg_probe: ff.available
      ? { duration_s: ff.duration_s, video: ff.video, audio: ff.audio }
      : { available: false },
  };
}

function firstStream(info, handler, mediaKey) {
  const track = info.tracks.find((entry) => entry.handler === handler || (mediaKey === "video" && entry.width));
  if (track) return track;
  return info.ffmpeg_probe?.[mediaKey] ?? null;
}

// ---- Tools --------------------------------------------------------------------

async function toolVideoProbe(args) {
  return probeFile(args?.path);
}

async function toolVideoToAudio(args) {
  const { file } = resolveExisting(args?.input, "input");
  const format = String(args?.format ?? "wav").toLowerCase();
  const extMap = { wav: ".wav", mp3: ".mp3", aac: ".m4a", m4a: ".m4a", copy: path.extname(file) || ".mka" };
  if (!(format in extMap)) throw new Error(`unsupported format ${JSON.stringify(format)} (use wav, mp3, aac, copy)`);
  let output = resolveOutput(args?.output, file, "audio");
  if (path.resolve(output) === path.resolve(file)) output = resolveOutput(undefined, output, "audio");
  if (!args?.output && format !== "copy") {
    const parsed = path.parse(file);
    output = path.join(parsed.dir, `${parsed.name}.audio${extMap[format]}`);
  }
  const ffArgs = ["-y", "-hide_banner", "-loglevel", "error", "-i", file, "-vn"];
  if (format === "wav") ffArgs.push("-c:a", "pcm_s16le");
  else if (format === "mp3") ffArgs.push("-c:a", "libmp3lame", "-b:a", String(args?.bitrate ?? "128k"));
  else if (format === "aac" || format === "m4a") ffArgs.push("-c:a", "aac", "-b:a", String(args?.bitrate ?? "128k"), "-movflags", "+faststart");
  else ffArgs.push("-c:a", "copy");
  let temp = null;
  if (path.resolve(output) === path.resolve(file)) {
    temp = `${output}.tmp-${process.pid}${path.extname(output) || ".mka"}`;
    ffArgs.push(temp);
  } else ffArgs.push(output);
  runFfmpeg(ffArgs);
  if (temp) {
    fs.renameSync(temp, output);
  }
  const stat = fs.statSync(output);
  const info = ffmpegInspect(output);
  return {
    ok: true,
    input: file,
    output,
    format,
    bytes: stat.size,
    duration_s: info.duration_s,
    audio: info.audio,
  };
}

async function toolAudioRead(args) {
  const { file, stat } = resolveExisting(args?.path, "path");
  const info = probeFile(file);
  const audio = firstStream(info, "soun", "audio");
  if (!audio) throw new Error("no audio stream in input");
  const streams = Math.max(4, Math.min(Number(args?.peaks) || 32, 512));
  const maxSeconds = Math.max(1, Math.min(Number(args?.max_seconds) || 120, 600));
  const ffmpeg = requireFfmpeg();
  const result = spawnSync(
    ffmpeg,
    ["-hide_banner", "-loglevel", "error", "-i", file, "-vn", "-ac", "1", "-ar", "8000", "-t", String(maxSeconds), "-f", "s16le", "-"],
    { timeout: 120_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error) throw new Error(`ffmpeg: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`ffmpeg audio decode failed: ${String(result.stderr ?? "").trim().slice(-400)}`);
  const buffer = result.stdout;
  if (!Buffer.isBuffer(buffer) || buffer.length < 2) throw new Error("decoded audio is empty");
  const samples = Math.floor(buffer.length / 2);
  const values = new Array(Math.min(streams, samples)).fill(0);
  let sumSquares = 0;
  let peak = 0;
  for (let index = 0; index < samples; index += 1) {
    const sample = buffer.readInt16LE(index * 2) / 32768;
    const abs = Math.abs(sample);
    sumSquares += sample * sample;
    if (abs > peak) peak = abs;
    const bucket = Math.floor((index * values.length) / samples);
    if (abs > values[bucket]) values[bucket] = abs;
  }
  const round = (number) => Math.round(number * 10_000) / 10_000;
  return {
    ok: true,
    path: file,
    bytes: stat.size,
    container: info.container,
    duration_s: info.duration_s ?? samples / 8000,
    codec: audio.codec ?? null,
    source_sample_rate: audio.sample_rate ?? null,
    source_channels: audio.channels ?? null,
    analysis: { sample_rate: 8000, channels: 1, sampled_seconds: Math.round((samples / 8000) * 1000) / 1000 },
    peaks: values.map(round),
    peak_max: round(peak),
    rms: round(Math.sqrt(sumSquares / samples)),
  };
}

async function toolVideoMetaEdit(args) {
  const { file } = resolveExisting(args?.input, "input");
  const output = resolveOutput(args?.output, file, "edited");
  const ffArgs = ["-y", "-hide_banner", "-loglevel", "error", "-i", file, "-map", "0", "-c", "copy"];
  if (args?.clear === true) ffArgs.push("-map_metadata", "-1");
  const changed = {};
  for (const key of ["title", "comment", "artist", "album", "date", "genre", "description"]) {
    if (typeof args?.[key] === "string") {
      ffArgs.push("-metadata", `${key}=${args[key]}`);
      changed[key] = args[key];
    }
  }
  const isMp4 = /\.(mp4|m4v|mov|m4a)$/i.test(output) || probeFile(file).container === "mp4";
  if (isMp4) ffArgs.push("-movflags", "+faststart");
  const sameFile = path.resolve(output) === path.resolve(file);
  const target = sameFile ? `${output}.tmp-${process.pid}${path.extname(output) || ".mp4"}` : output;
  ffArgs.push(target);
  runFfmpeg(ffArgs);
  if (sameFile) fs.renameSync(target, output);
  const stat = fs.statSync(output);
  const info = probeFile(output);
  return { ok: true, input: file, output, bytes: stat.size, changed, metadata: info.metadata, container: info.container };
}

async function toolVideoCrop(args) {
  const { file } = resolveExisting(args?.input, "input");
  const info = probeFile(file);
  const video = firstStream(info, "vide", "video");
  if (!video) throw new Error("no video stream in input");
  const width = Number(args?.width);
  const height = Number(args?.height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2) throw new Error("width and height must be integers >= 2");
  if (width % 2 || height % 2) throw new Error("width and height must be even for yuv420p/H.264");
  const sourceWidth = Number(video.width);
  const sourceHeight = Number(video.height);
  if (sourceWidth && width > sourceWidth) throw new Error(`width ${width} exceeds source width ${sourceWidth}`);
  if (sourceHeight && height > sourceHeight) throw new Error(`height ${height} exceeds source height ${sourceHeight}`);
  const x = args?.x !== undefined ? Number(args.x) : sourceWidth ? Math.floor((sourceWidth - width) / 2) : 0;
  const y = args?.y !== undefined ? Number(args.y) : sourceHeight ? Math.floor((sourceHeight - height) / 2) : 0;
  if (x < 0 || y < 0 || (sourceWidth && x + width > sourceWidth) || (sourceHeight && y + height > sourceHeight)) {
    throw new Error("crop box is outside the source frame");
  }
  const output = resolveOutput(args?.output, file, "crop");
  const ffArgs = ["-y", "-hide_banner", "-loglevel", "error"];
  if (args?.start !== undefined) ffArgs.push("-ss", String(Number(args.start)));
  ffArgs.push("-i", file);
  if (args?.duration !== undefined) ffArgs.push("-t", String(Number(args.duration)));
  ffArgs.push(
    "-vf", `crop=${width}:${height}:${x}:${y}`,
    "-c:v", "libx264", "-preset", "veryfast", "-crf", String(clampInt(args?.crf ?? 24, 0, 51)),
    "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", output,
  );
  runFfmpeg(ffArgs);
  const stat = fs.statSync(output);
  const result = probeFile(output);
  const outVideo = result.tracks.find((track) => track.width && track.height);
  return {
    ok: true,
    input: file,
    output,
    bytes: stat.size,
    width: outVideo?.width ?? width,
    height: outVideo?.height ?? height,
    x,
    y,
    source_width: sourceWidth || null,
    source_height: sourceHeight || null,
    duration_s: result.duration_s,
    encoder: { codec: "libx264", preset: "veryfast", crf: clampInt(args?.crf ?? 24, 0, 51) },
  };
}

function ffmpegHasFilter(name) {
  const ffmpeg = findFfmpeg();
  if (!ffmpeg) return false;
  const result = spawnSync(ffmpeg, ["-hide_banner", "-filters"], { encoding: "utf8", timeout: 10_000 });
  if (result.status !== 0) return false;
  return new RegExp(`^\\s*\\S+\\s+${name}\\s`, "m").test(String(result.stdout ?? ""));
}

function pickFontFamily(explicit) {
  const fcQuery = findBinary("fc-query", "FC_QUERY_PATH");
  if (explicit && fcQuery) {
    const result = spawnSync(fcQuery, ["-f", "%{family}", explicit], { encoding: "utf8", timeout: 5000 });
    const candidate = String(result.stdout ?? "").split(",")[0].trim();
    if (result.status === 0 && candidate) return candidate;
  }
  if (explicit) return path.basename(explicit).replace(/\.(ttf|otf|ttc)$/i, "");
  const fcMatch = findBinary("fc-match", "FC_MATCH_PATH");
  if (fcMatch) {
    for (const family of ["Noto Sans Bengali", "DejaVu Sans"]) {
      const result = spawnSync(fcMatch, ["-f", "%{family}", family], { encoding: "utf8", timeout: 5000 });
      const candidate = String(result.stdout ?? "").split(",")[0].trim();
      if (result.status === 0 && candidate) return candidate;
    }
  }
  return "Sans";
}

function assColor(value) {
  const raw = String(value ?? "white").trim();
  const named = { white: "FFFFFF", black: "000000", red: "FF0000", green: "00FF00", blue: "0000FF", yellow: "FFFF00", cyan: "00FFFF", magenta: "FF00FF" };
  const lower = raw.toLowerCase();
  if (lower in named) return `&H00${named[lower]}`;
  const hex = raw.match(/^#?([0-9a-fA-F]{6})$/);
  if (hex) {
    const [r, g, b] = [hex[1].slice(0, 2), hex[1].slice(2, 4), hex[1].slice(4, 6)];
    return `&H00${(b + g + r).toUpperCase()}`;
  }
  return "&H00FFFFFF";
}

function assTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = (total % 60).toFixed(2).padStart(5, "0");
  return `${hours}:${String(minutes).padStart(2, "0")}:${secs}`;
}

function buildAss({ text, fontFamily, fontSize, color, position, playWidth, playHeight, start, end }) {
  const alignment = position === "top" ? 8 : position === "center" ? 5 : 2;
  const marginV = position === "center" ? 0 : 24;
  const endTime = end !== undefined ? assTime(end) : "9:59:59.00";
  const lines = String(text).split(/\r?\n/);
  const events = lines
    .map((line, index) => {
      const dy = index > 0 ? `\\N` : "";
      return `Dialogue: 0,${assTime(start ?? 0)},${endTime},Default,,0,0,0,,${dy}${line.replace(/}/g, "\\}")}`;
    })
    .join("\n");
  // BorderStyle 3 paints an opaque box behind the text; outline doubles as padding.
  return `\ufeff[Script Info]
ScriptType: v4.00+
PlayResX: ${playWidth}
PlayResY: ${playHeight}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,${fontFamily},${fontSize},${color},${color},&H96000000,&H96000000,0,0,0,0,100,100,0,0,3,8,0,${alignment},24,24,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events}
`;
}

async function toolVideoTitle(args) {
  const { file } = resolveExisting(args?.input, "input");
  const text = String(args?.text ?? "");
  if (!text.trim()) throw new Error("text is required");
  const output = resolveOutput(args?.output, file, "titled");
  const position = String(args?.position ?? "bottom").toLowerCase();
  if (!["top", "center", "bottom"].includes(position)) throw new Error("position must be top, center or bottom");
  const fontSize = clampInt(args?.font_size ?? 28, 6, 400);
  if (!ffmpegHasFilter("ass")) {
    throw new Error("this ffmpeg build has neither drawtext nor libass `ass` filter; cannot burn text");
  }
  const info = probeFile(file);
  const video = firstStream(info, "vide", "video");
  const playWidth = Number(video?.width) || 1280;
  const playHeight = Number(video?.height) || 720;
  const fontFile = args?.font_file ? resolveExisting(args.font_file, "font_file").file : null;
  const fontFamily = pickFontFamily(fontFile);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "video-forge-title-"));
  try {
    if (fontFile) fs.copyFileSync(fontFile, path.join(tempDir, path.basename(fontFile)));
    const ass = buildAss({
      text,
      fontFamily,
      fontSize,
      color: assColor(args?.color),
      position,
      playWidth,
      playHeight,
      start: args?.start,
      end: args?.end,
    });
    fs.writeFileSync(path.join(tempDir, "title.ass"), ass, "utf8");
    const ffArgs = ["-y", "-hide_banner", "-loglevel", "error", "-i", file];
    if (args?.duration !== undefined) ffArgs.push("-t", String(Number(args.duration)));
    const filter = fontFile ? "ass=title.ass:fontsdir=." : "ass=title.ass";
    ffArgs.push(
      "-vf", filter,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", String(clampInt(args?.crf ?? 24, 0, 51)),
      "-pix_fmt", "yuv420p", "-c:a", "copy", "-movflags", "+faststart", output,
    );
    runFfmpeg(ffArgs, { cwd: tempDir });
    const stat = fs.statSync(output);
    const outInfo = probeFile(output);
    return {
      ok: true,
      input: file,
      output,
      bytes: stat.size,
      text,
      position,
      font: fontFamily,
      renderer: "libass",
      duration_s: outInfo.duration_s,
    };
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
};

/**
 * Serve the HTML scene folder on 127.0.0.1 so snap-confined Chromium can load
 * it (file:// under hidden dirs is blocked by the snap home interface).
 */
function startStaticServer(rootDir) {
  const root = path.resolve(rootDir);
  const server = http.createServer((request, response) => {
    try {
      const urlPath = decodeURIComponent(String(request.url ?? "/").split("?")[0]);
      const relative = urlPath === "/" ? "" : urlPath.replace(/^\/+/, "");
      const target = path.resolve(root, relative || "index.html");
      if (target !== root && !target.startsWith(root + path.sep)) {
        response.writeHead(403).end("forbidden");
        return;
      }
      const stat = fs.statSync(target);
      const file = stat.isDirectory() ? path.join(target, "index.html") : target;
      const body = fs.readFileSync(file);
      response.writeHead(200, {
        "content-type": MIME_TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "no-store",
      });
      response.end(body);
    } catch {
      response.writeHead(404, { "content-type": "text/plain" }).end("not found");
    }
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({ port, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

class CdpConnection {
  constructor(url) {
    this.ws = new WebSocket(url);
    this.nextId = 1;
    this.pending = new Map();
    this.waiters = new Map();
    this.ws.addEventListener("message", (event) => {
      let message;
      try {
        const text = typeof event.data === "string" ? event.data : Buffer.from(event.data).toString("utf8");
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const waiter = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(waiter.timer);
        if (message.error) waiter.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
        else waiter.resolve(message.result ?? {});
        return;
      }
      if (message.method && this.waiters.has(message.method)) {
        const list = this.waiters.get(message.method);
        this.waiters.delete(message.method);
        for (const waiter of list) {
          clearTimeout(waiter.timer);
          waiter.resolve(message.params ?? {});
        }
      }
    });
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", (event) => reject(new Error(`CDP websocket error: ${event?.message ?? "failed"}`)));
    });
  }

  async send(method, params = {}, timeoutMs = RENDER_TIMEOUT_MS) {
    await this.opened;
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  waitFor(method, timeoutMs = RENDER_TIMEOUT_MS) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`CDP event ${method} timed out after ${timeoutMs}ms`)), timeoutMs);
      const list = this.waiters.get(method) ?? [];
      list.push({ resolve, reject, timer });
      this.waiters.set(method, list);
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

async function toolVideoFromHtml(args) {
  const { file: htmlPath } = resolveExisting(args?.html, "html");
  if (!args?.output) throw new Error("output is required");
  const output = path.resolve(expandHome(args.output));
  fs.mkdirSync(path.dirname(output), { recursive: true });
  const fps = clampInt(args?.fps ?? 12, 1, 60);
  const duration = Number(args?.duration ?? 2);
  if (!Number.isFinite(duration) || duration <= 0) throw new Error("duration must be a positive number of seconds");
  if (duration * fps > 3600) throw new Error("refusing to render more than 3600 frames in one call");
  const frames = Math.max(1, Math.round(duration * fps));
  const width = clampInt(args?.width ?? 640, 16, 8192);
  const height = clampInt(args?.height ?? 360, 16, 8192);
  const quality = clampInt(args?.quality ?? 75, 10, 100);
  const crf = clampInt(args?.crf ?? 24, 0, 51);
  const audio = args?.audio ? resolveExisting(args.audio, "audio").file : null;
  const ffmpeg = requireFfmpeg();
  const browser = findBrowser(args?.browser);
  if (!browser) throw new Error("no Chromium/Chrome binary found (install chromium or set CDP_BROWSER_PATH)");

  const cacheBase = path.join(os.homedir(), ".cache", "video-forge");
  fs.mkdirSync(cacheBase, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(cacheBase, "run-"));
  const profile = path.join(tempDir, "profile");
  let browserProc = null;
  let cdp = null;
  let ff = null;
  let staticServer = null;
  try {
    staticServer = await startStaticServer(path.dirname(htmlPath));
    const port = await freePort();
    browserProc = spawn(
      browser,
      [
        "--headless=new",
        "--no-sandbox",
        "--disable-gpu",
        "--disable-dev-shm-usage",
        "--hide-scrollbars",
        "--mute-audio",
        "--no-first-run",
        "--no-default-browser-check",
        `--remote-debugging-port=${port}`,
        `--user-data-dir=${profile}`,
        `--window-size=${width},${height}`,
        "about:blank",
      ],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    let browserErr = "";
    browserProc.stderr.on("data", (chunk) => {
      browserErr = (browserErr + chunk.toString()).slice(-4000);
    });

    const dbg = process.env.VIDEO_FORGE_DEBUG === "1";
    const t0 = Date.now();
    const mark = (label) => dbg && process.stderr.write(`[video-forge +${Date.now() - t0}ms] ${label}\n`);
    let target = null;
    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      if (browserProc.exitCode !== null) {
        throw new Error(`browser exited ${browserProc.exitCode}: ${browserErr.slice(-500)}`);
      }
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1500) });
        if (response.ok) {
          const list = await response.json();
          target = list.find((entry) => entry.type === "page" && entry.webSocketDebuggerUrl);
          if (target) break;
        }
      } catch {
        /* browser still starting */
      }
      await sleep(150);
    }
    if (!target) throw new Error(`no CDP page target on port ${port}: ${browserErr.slice(-300)}`);
    mark("cdp target ready");

    cdp = new CdpConnection(target.webSocketDebuggerUrl);
    await cdp.send("Page.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: false });
    const loaded = cdp.waitFor("Page.loadEventFired", 15_000).catch(() => null);
    const sceneUrl = `http://127.0.0.1:${staticServer.port}/${encodeURIComponent(path.basename(htmlPath))}`;
    await cdp.send("Page.navigate", { url: sceneUrl });
    await loaded;
    await sleep(args?.wait_ms !== undefined ? Math.max(0, Number(args.wait_ms)) : 200);

    const renderProbe = await cdp.send("Runtime.evaluate", {
      expression: "typeof window.renderAt === 'function'",
      returnByValue: true,
    });
    const hasRenderAt = renderProbe?.result?.value === true;
    mark(`page loaded, renderAt=${hasRenderAt}`);

    const ffArgs = [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "image2pipe", "-vcodec", "mjpeg", "-framerate", String(fps), "-i", "-",
    ];
    if (audio) ffArgs.push("-i", audio);
    ffArgs.push("-c:v", "libx264", "-preset", "veryfast", "-crf", String(crf), "-pix_fmt", "yuv420p");
    if (audio) ffArgs.push("-c:a", "aac", "-b:a", "128k", "-shortest");
    else ffArgs.push("-an");
    ffArgs.push("-movflags", "+faststart", output);
    ff = spawn(ffmpeg, ffArgs, { stdio: ["pipe", "ignore", "pipe"] });
    let ffErr = "";
    ff.stderr.on("data", (chunk) => {
      ffErr = (ffErr + chunk.toString()).slice(-4000);
    });
    ff.stdin.on("error", () => {});
    const ffDone = new Promise((resolve, reject) => {
      ff.on("error", reject);
      ff.on("close", (code) => {
        if (code === 0) resolve();
        else reject(new Error(`ffmpeg exited ${code}: ${ffErr.slice(-800)}`));
      });
    });
    ffDone.catch(() => {});

    for (let index = 0; index < frames; index += 1) {
      const t = index / fps;
      if (hasRenderAt) {
        await cdp.send("Runtime.evaluate", {
          expression: `window.renderAt(${t})`,
          awaitPromise: true,
          returnByValue: true,
        });
      }
      const shot = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality });
      const frame = Buffer.from(shot.data, "base64");
      if (!ff.stdin.write(frame)) {
        await new Promise((resolve) => ff.stdin.once("drain", resolve));
      }
    }
    ff.stdin.end();
    mark(`frames written (${frames})`);
    await ffDone;
    mark("ffmpeg done");
    const stat = fs.statSync(output);
    return {
      ok: true,
      output,
      bytes: stat.size,
      width,
      height,
      fps,
      frames,
      duration_s: frames / fps,
      renderer: hasRenderAt ? "renderAt" : "static",
      cdp: true,
      browser,
      audio: audio ?? null,
    };
  } finally {
    try {
      cdp?.close();
    } catch {
      /* ignore */
    }
    if (staticServer) {
      try {
        await staticServer.close();
      } catch {
        /* ignore */
      }
    }
    if (browserProc && browserProc.exitCode === null) {
      try {
        browserProc.kill("SIGTERM");
      } catch {
        /* ignore */
      }
      await Promise.race([new Promise((resolve) => browserProc.once("exit", resolve)), sleep(1500)]);
      if (browserProc.exitCode === null) {
        try {
          browserProc.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    }
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

export const TOOLS = [
  {
    name: "video_probe",
    description: "Read a video/audio container as binary: top-level atoms, header bytes, duration, tracks and metadata.",
    inputSchema: {
      type: "object",
      properties: { path: { type: "string", description: "Path to the media file" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "video_to_audio",
    description: "Extract the audio track from a video via OS-native ffmpeg (wav/mp3/aac or stream copy).",
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string", description: "Path to the source video/audio" },
        output: { type: "string", description: "Output audio path (optional)" },
        format: { type: "string", enum: ["wav", "mp3", "aac", "copy"], description: "Output audio format (default wav)" },
        bitrate: { type: "string", description: "Bitrate for mp3/aac (default 128k)" },
      },
      required: ["input"],
      additionalProperties: false,
    },
  },
  {
    name: "audio_read",
    description: "Read audio as compact data: duration, codec, RMS and a normalized peak envelope (works on video audio too).",
    inputSchema: {
      type: "object",
      properties: {
        path: { type: "string", description: "Path to an audio or video file" },
        peaks: { type: "integer", description: "Number of peak buckets (default 32)" },
        max_seconds: { type: "integer", description: "Analyze at most this many seconds (default 120)" },
      },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "video_meta_edit",
    description: "Edit specific metadata values (title/artist/comment/...) and rewrite the container losslessly with -c copy.",
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string", description: "Path to the source media" },
        output: { type: "string", description: "Output path (optional)" },
        title: { type: "string" },
        comment: { type: "string" },
        artist: { type: "string" },
        album: { type: "string" },
        date: { type: "string" },
        genre: { type: "string" },
        description: { type: "string" },
        clear: { type: "boolean", description: "Drop existing metadata before adding new values" },
      },
      required: ["input"],
      additionalProperties: false,
    },
  },
  {
    name: "video_crop",
    description: "Crop a video frame (optional trim) with a small libx264 veryfast re-encode; audio is copied.",
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        width: { type: "integer", description: "Even crop width" },
        height: { type: "integer", description: "Even crop height" },
        x: { type: "integer", description: "Crop X (default center)" },
        y: { type: "integer", description: "Crop Y (default center)" },
        start: { type: "number", description: "Optional trim start in seconds" },
        duration: { type: "number", description: "Optional trim duration in seconds" },
        crf: { type: "integer", description: "x264 CRF 0-51 (default 24)" },
      },
      required: ["input", "width", "height"],
      additionalProperties: false,
    },
  },
  {
    name: "video_title",
    description: "Burn a title text onto a video (top/center/bottom) with OS fonts; audio is copied.",
    inputSchema: {
      type: "object",
      properties: {
        input: { type: "string" },
        output: { type: "string" },
        text: { type: "string" },
        position: { type: "string", enum: ["top", "center", "bottom"], description: "Default bottom" },
        font_size: { type: "integer", description: "Default 28" },
        color: { type: "string", description: "Color name or #RRGGBB (default white)" },
        font_file: { type: "string", description: "Optional explicit font file" },
        start: { type: "number" },
        end: { type: "number" },
        duration: { type: "number" },
        crf: { type: "integer" },
      },
      required: ["input", "text"],
      additionalProperties: false,
    },
  },
  {
    name: "video_from_html",
    description: "Generate video from an HTML scene deterministically via CDP: calls renderAt(t) per frame and pipes frames into ffmpeg stdin.",
    inputSchema: {
      type: "object",
      properties: {
        html: { type: "string", description: "Path to the HTML scene (may expose window.renderAt(t))" },
        output: { type: "string", description: "Output video path (mp4)" },
        duration: { type: "number", description: "Seconds (default 2)" },
        fps: { type: "integer", description: "Frames per second (default 12)" },
        width: { type: "integer", description: "Viewport width (default 640)" },
        height: { type: "integer", description: "Viewport height (default 360)" },
        audio: { type: "string", description: "Optional audio file to mux" },
        quality: { type: "integer", description: "JPEG screenshot quality 10-100 (default 75)" },
        crf: { type: "integer", description: "x264 CRF (default 24)" },
        wait_ms: { type: "integer", description: "Wait after load before frames (default 200)" },
        browser: { type: "string", description: "Optional Chromium/Chrome binary path" },
      },
      required: ["html", "output"],
      additionalProperties: false,
    },
  },
];

const HANDLERS = {
  video_probe: toolVideoProbe,
  video_to_audio: toolVideoToAudio,
  audio_read: toolAudioRead,
  video_meta_edit: toolVideoMetaEdit,
  video_crop: toolVideoCrop,
  video_title: toolVideoTitle,
  video_from_html: toolVideoFromHtml,
};

export async function handleRpc(request) {
  const { id, method, params } = request ?? {};
  if (method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params?.protocolVersion || "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "video-forge", version: VERSION },
      },
    };
  }
  if (method === "tools/list") return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
  if (method === "ping") return { jsonrpc: "2.0", id, result: {} };
  if (method === "tools/call") {
    const name = params?.name;
    const handler = HANDLERS[name];
    if (!handler) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: `Error: unknown tool ${JSON.stringify(name)}` }], isError: true },
      };
    }
    try {
      const result = await handler(params?.arguments ?? {});
      return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: JSON.stringify(result, null, 2) }] } };
    } catch (error) {
      return {
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: `Error: ${String(error?.message ?? error)}` }], isError: true },
      };
    }
  }
  return { jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } };
}

async function main() {
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  process.stderr.write(`video-forge MCP ${VERSION} (stdio, zero deps)\n`);
  let chain = Promise.resolve();
  rl.on("line", (line) => {
    const text = line.trim();
    if (!text) return;
    chain = chain.then(async () => {
      let request;
      try {
        request = JSON.parse(text);
      } catch {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
        return;
      }
      if (request.id === undefined || request.id === null) return;
      try {
        process.stdout.write(JSON.stringify(await handleRpc(request)) + "\n");
      } catch (error) {
        process.stdout.write(
          JSON.stringify({ jsonrpc: "2.0", id: request.id, error: { code: -32603, message: String(error?.message ?? error) } }) + "\n",
        );
      }
    });
  });
  await new Promise((resolve) => rl.on("close", resolve));
}

const invokedDirectly = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    process.stderr.write(`fatal: ${error?.stack ?? error}\n`);
    process.exit(1);
  });
}
