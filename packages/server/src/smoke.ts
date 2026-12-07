/**
 * One real paint call against the Anthropic API, for checking the setup:
 *   npm run smoke -w @vanbot/server -- "paint a red sun over a blue sea"
 * Uses the settings in .env (MODEL, THINKING_BUDGET, ...). Costs one request.
 */
import { deflateSync } from "node:zlib";
import { createPainter } from "./claude.js";
import { config } from "./config.js";

export { blankPng };

/** A blank PNG in the background colour (no canvas library needed). */
function blankPng(w: number, h: number, hex: string): Buffer {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const row = Buffer.alloc(1 + w * 3);
  for (let x = 0; x < w; x++) row.set([r, g, b], 1 + x * 3);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const instruction = process.argv.slice(2).join(" ") || "paint a red sun over a blue sea";
const painter = createPainter(config);
const t0 = Date.now();
const res = await painter
  .paint({
    instruction,
    previousInstructions: [],
    imageBase64: blankPng(config.CANVAS_WIDTH, config.CANVAS_HEIGHT, config.BACKGROUND_COLOR).toString("base64"),
    step: 1,
    totalStrokesSoFar: 0,
  })
  .catch((err: Error) => {
    console.error(`\nSmoke test failed: ${err.message}`);
    process.exit(1);
  });
console.log(`\n${res.strokes.length} strokes, done=${res.done}, usage=${JSON.stringify(res.usage)}, ${Date.now() - t0} ms`);
console.log("first strokes:", JSON.stringify(res.strokes.slice(0, 3)));
