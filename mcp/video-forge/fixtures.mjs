import { spawnSync } from "node:child_process";

export function hasFfmpeg() {
  const bin = process.env.FFMPEG_PATH || "ffmpeg";
  const result = spawnSync(bin, ["-hide_banner", "-version"], { encoding: "utf8", timeout: 10_000 });
  return !result.error && result.status === 0;
}

/** 160x120 @10fps, 1 second H.264 + AAC sample made by the OS ffmpeg binary. */
export function makeMediaFixture(output) {
  const bin = process.env.FFMPEG_PATH || "ffmpeg";
  const result = spawnSync(
    bin,
    [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "testsrc=size=160x120:rate=10:duration=1",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
      "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
      "-c:a", "aac", "-b:a", "64k", "-shortest", output,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  if (result.error || result.status !== 0) {
    throw new Error(`fixture ffmpeg failed: ${result.error?.message ?? result.stderr}`);
  }
  return output;
}

/** Deterministic HTML scene contract: window.renderAt(t) paints the frame. */
export const HTML_SCENE = `<!doctype html>
<html>
<head><meta charset="utf-8"><style>html,body{margin:0;background:#000;overflow:hidden}</style></head>
<body>
<canvas id="c" width="320" height="180"></canvas>
<script>
const c = document.getElementById("c");
const g = c.getContext("2d");
window.renderAt = function (t) {
  const hue = Math.round((t % 1) * 300);
  g.fillStyle = "hsl(" + hue + ",70%,45%)";
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = "#fff";
  g.font = "24px sans-serif";
  g.fillText("t=" + t.toFixed(2), 20, 100);
};
window.renderAt(0);
</script>
</body>
</html>
`;
