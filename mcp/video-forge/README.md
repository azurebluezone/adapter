# video-forge MCP

ভিডিওকে "ভিডিও" হিসেবে না ভেবে **ডাটা** হিসেবে ধরা একটা হালকা stdio MCP server
(`server.mjs`, শূন্য npm dependency): কনটেইনার বাইনারি সরাসরি পড়া, নির্দিষ্ট মান
এডিট করা, আর ছোট রি-এনকোড। GPU, OpenCV, moviepy, ffprobe — কিছুই লাগে না;
শুধু OS-এর `ffmpeg` আর (ব্রাউজার ভিডিওর জন্য) Chromium-এর raw CDP।

## Tools (৭টি)

| Tool | কী করে | খরচ |
|---|---|---|
| `video_probe` | MP4 atom (ftyp/moov/mvhd/tkhd/stsd), WAV header, duration, track, metadata — নিজের বাইনারি পার্সার | কোনোটাই encode করে না |
| `video_to_audio` | ভিডিও → অডিও (`wav`/`mp3`/`aac`/`copy`) OS ffmpeg দিয়ে | শুধু অডিও decode |
| `audio_read` | অডিও ডাটা: duration, codec, RMS + ছোট peak envelope (ভিডিওর অডিও ট্র্যাকেও চলে) | ৮kHz mono decode, ক্যাপসহ |
| `video_meta_edit` | title/artist/comment ইত্যাদি নির্দিষ্ট মান এডিট, `-c copy` দিয়ে lossless rewrite | শূন্য re-encode |
| `video_crop` | crop (ঐচ্ছিক trim), `libx264 veryfast` ছোট রি-এনকোড, অডিও copy | h264 veryfast |
| `video_title` | টাইটেল টেক্সট বার্ন (top/center/bottom), OS font (`fc-match`), অডিও copy | h264 veryfast |
| `video_from_html` | HTML দৃশ্য → ভিডিও: raw CDP, প্রতি ফ্রেমে `window.renderAt(t)`, JPEG ফ্রেম সরাসরি ffmpeg stdin-এ | GPU নেই, RAM বাফার নেই |

## ভিডিও-অ্যাজ-ডাটা নিয়ম

1. **পড়া:** `video_probe` ফাইলের প্রথম ৬৪ বাইট hex + top-level box list দেয়, আর
   `mvhd`/`tkhd`/`stsd` থেকে duration, width/height, codec বের করে — `ffprobe`
   না থাকলেও (এই মেশিনে `ffprobe` শুধু একটা shim)। `audio_read` raw PCM-কে
   ৩২টা peak value-এ নামিয়ে কম্প্যাক্ট JSON দেয়।
2. **এডিট:** `video_meta_edit` শুধু নির্দিষ্ট tag লেখে আর `-c copy` করে; ফ্রেম
   বদলায় না। crop/title দরকার হলে `veryfast` + CRF 24 রি-এনকোড, অডিও copy।
3. **ব্রাউজার ভিডিও:** HTML পেজ `window.renderAt(t)` দিলে ফ্রেম deterministic —
   মেশিন ধীর হলে ভিডিওর গতি বদলায় না, শুধু সময় বাড়ে। ফ্রেম stdin-এ pipe হয়,
   মাঝে ডিস্কে JPEG সিকোয়েন্স লেখা হয় না।

## উদাহরণ

```jsonc
// probe
{ "path": "clip.mp4" }

// video -> audio
{ "input": "clip.mp4", "format": "wav" }

// specific value edit (lossless)
{ "input": "clip.mp4", "output": "tagged.mp4", "title": "Demo", "artist": "Jarin" }

// crop + trim
{ "input": "clip.mp4", "output": "cropped.mp4", "width": 640, "height": 360, "start": 1, "duration": 5 }

// title
{ "input": "clip.mp4", "output": "titled.mp4", "text": "শিরোনাম", "position": "bottom" }

// browser scene via CDP
{ "html": "scene.html", "output": "out.mp4", "duration": 3, "fps": 12, "width": 640, "height": 360 }
```

## চালানো

```bash
node mcp/video-forge/server.mjs       # stdio MCP
node mcp/video-forge/selfcheck.mjs    # ffmpeg দিয়ে live probe/edit
node --test mcp/video-forge/test/*.test.mjs
```

## সীমা ও নীতি (সৎ নোট)

- `video_from_html`-এ পেজকে `renderAt(t)` দিতে হবে; না দিলে স্ট্যাটিক পেজের
  ফ্রেমই N বার যাবে (`renderer: "static"` রিপোর্ট হয়)।
- ব্রাউজার ভিডিওর গতি=fps × duration; ২C/৪T মেশিনে ৩০fps/1080p ভারী — ডিফল্ট
  640×360@12fps, দরকারে বাড়াও।
- Snap Chromium-এর প্রাইভেট `/tmp`-এর কারণে HTML ফাইল ের ভেতরে থাকা ভালো
  (temp profile `~/.cache/video-forge/`-এ তৈরি হয়)। `CDP_BROWSER_PATH` /
  `FFMPEG_PATH` দিয়ে বাইনারি override করা যায়।
- `video_to_audio` `copy` করলে কনটেইনার/এক্সটেনশন মিলতে হবে; না মিললে `wav`
  বা `aac` বেছে নাও।
- কোনো নেটওয়ার্ক বা API key নেই; সব কাজ লোকাল ফাইল আর OS বাইনারিতে।
