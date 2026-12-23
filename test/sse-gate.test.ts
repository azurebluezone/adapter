// Regression tests for the streaming response gate SSE frame handling.
//
// The gate used to hold any network chunk whose raw text mentioned a terminal
// marker and emit it at the end of the stream, which reordered content that
// quoted `[DONE]`, "message_stop" or "response.completed" and corrupted the
// OpenAI chat-completions stream. Only a real terminal frame may be held.

import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { applyResponseGate } from "../src/zombie/responseGate.ts";

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zombiecoder-sse-"));
  fs.mkdirSync(path.join(root, ".zombiecoder", "memory"), { recursive: true });
  return root;
}

function openAiFrame(content: string): string {
  return `data: ${JSON.stringify({
    id: "chatcmpl-test",
    object: "chat.completion.chunk",
    created: 1,
    model: "test-model",
    choices: [{ index: 0, delta: { role: "assistant", content }, finish_reason: null }],
  })}\n\n`;
}

function chunkedResponse(chunks: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
}

function assertValidSseFrames(output: string): Array<Record<string, unknown>> {
  const frames = output.split(/\r?\n\r?\n/).filter((frame) => frame.trim().length > 0);
  assert.ok(frames.length >= 2, "expected at least a content and terminal frame");
  const payloads: Array<Record<string, unknown>> = [];
  for (const frame of frames) {
    for (const line of frame.split(/\r?\n/)) {
      if (!/^data:\s*/.test(line)) continue;
      const data = line.replace(/^data:\s*/, "").trim();
      if (data === "[DONE]") continue;
      const parsed = JSON.parse(data);
      assert.equal(typeof parsed, "object");
      payloads.push(parsed);
    }
  }
  return payloads;
}

test("response gate keeps content quoting [DONE] intact across mid-frame chunk splits", async () => {
  const root = tempRoot();
  try {
    const claim = "I fixed the login bug [DONE] and the issue was the poll timer and the stale HTML.";
    const frame = openAiFrame(claim);
    const cut = frame.indexOf("[DONE]") + "[DONE]".length;
    const response = chunkedResponse([
      frame.slice(0, cut),
      frame.slice(cut),
      "data: [DO",
      "NE]\n\n",
    ]);
    const result = await applyResponseGate(response, { allowedRoot: root });
    const output = await result.response.text();

    assert.ok(output.startsWith(frame), "the split content frame must be forwarded whole and in order");
    assert.equal(output.includes("[DONE]data:"), false, "held bytes must not merge with the terminal frame");
    assert.equal(
      (output.match(/\[DONE\]/g) ?? []).length,
      2,
      "one quoted [DONE] in content plus one terminal marker",
    );
    assert.ok(output.endsWith("data: [DONE]\n\n"), "the terminal frame must remain last");
    assertValidSseFrames(output);

    const advisory = output.indexOf("UNVERIFIED");
    assert.ok(advisory > 0, "an unproven claim still gets its advisory");
    assert.ok(output.indexOf(frame) < advisory && advisory < output.lastIndexOf("data: [DONE]"));

    const final = await result.settled;
    assert.equal(final.verdict.passed, false);
    assert.match(final.verdict.reason, /claim without evidence/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("response gate does not hold content quoting message_stop or response.completed", async () => {
  const root = tempRoot();
  try {
    const claim =
      'I fixed the login bug, the issue was the poll timer and the stale HTML; logs showed "message_stop" and "response.completed".';
    const frame = openAiFrame(claim);
    const cut = frame.indexOf('"message_stop"') + 5;
    const terminal = `data: ${JSON.stringify({
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    })}\n\n`;
    const response = chunkedResponse([
      frame.slice(0, cut),
      frame.slice(cut),
      terminal,
      "data: [DONE]\n\n",
    ]);
    const result = await applyResponseGate(response, { allowedRoot: root });
    const output = await result.response.text();

    assert.ok(output.startsWith(frame), "quoted terminal words must not reorder the content frame");
    assert.ok(output.indexOf(frame) < output.indexOf(terminal), "the content frame stays before the stop frame");
    assert.ok(output.indexOf("UNVERIFIED") < output.lastIndexOf("data: [DONE]"));
    assertValidSseFrames(output);

    const final = await result.settled;
    assert.equal(final.verdict.passed, false);
    assert.match(final.verdict.reason, /claim without evidence/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("response gate forwards a live content frame quoting [DONE] without waiting for stream end", async () => {
  const root = tempRoot();
  try {
    let push!: (text: string) => void;
    let close!: () => void;
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        push = (text) => controller.enqueue(encoder.encode(text));
        close = () => controller.close();
      },
    });
    const response = new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const result = await applyResponseGate(response, { allowedRoot: root });
    const reader = result.response.body!.getReader();
    const decoder = new TextDecoder();
    const frame = openAiFrame("live token with [DONE] inside");
    push(frame);

    const first = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error("content frame was buffered")), 1000),
      ),
    ]);
    assert.match(decoder.decode(first.value), /live token with \[DONE\] inside/);

    push("data: [DONE]\n\n");
    close();
    let rest = "";
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      rest += decoder.decode(next.value);
    }
    assert.match(rest, /data: \[DONE\]/);
    await result.settled;
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
