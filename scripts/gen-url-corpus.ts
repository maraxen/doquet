/**
 * Deterministic URL corpus for Python/TypeScript isSafeUrl comparison.
 * Input grid mirrors the Task 3 probe generator: base × host × first four
 * tails, a seeded sample of 500 control/slash/scheme strings, then the
 * special-strings list. Writes fixtures/ruling/url-corpus.json.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isSafeUrl } from "../src/ruling/v2/load.ts";

const BASE = [
  "http://",
  "https://",
  "HtTp://",
  "http:/",
  "http:",
  "https:\\\\",
  "http:\\/",
  "https:/\\",
];

const HOSTS = [
  "x",
  "a.b",
  "a b",
  "[::1]",
  "[::1",
  "[1::2::3]",
  "[::ffff:1.2.3.4]",
  "[1:2:3:4:5:6:1.2.3.4]",
  "[::1]:80",
  "[::1]x",
  "1.2.3.4",
  "1.2.3",
  "0x7f.1",
  "0x",
  "256.1.1.1",
  "1.2.3.4.5",
  "1.2.3.256",
  "0300.0250.1.1",
  "08.1",
  "1.2.3.4.",
  "1..2",
  "09",
  "a%41",
  "%",
  "%zz",
  "xn--",
  "ex\u00e4mple",
  "\uff21",
  "a\u00adb",
  "a_b",
  "a!b",
  "a$b",
  "a*b",
  "a'b",
  "a(b",
  "a,b",
  "a;b",
  "a=b",
  "a+b",
  "a&b",
  "a~b",
  "a:b:c",
  "a:",
  "a:80",
  "a:0",
  "a:65536",
  "a:99999999999",
  "a:-1",
  "a:+1",
  "a:8 0",
  "a:\uff18",
  "u@h",
  "u:p@h",
  "@h",
  "u@",
  "@",
  "u@@h",
  "u:p@h:80",
  "h@h@h",
  "a\x00b",
  "a\x7fb",
  "a<b",
  "a>b",
  "a^b",
  "a|b",
  "a{b",
  "a`b",
  'a"b',
  "a\\b",
  "a#b",
  "a?b",
  "a/b",
  "a.b.",
  "..",
  ".",
  " ",
  "",
  "localhost",
  "0",
  "0.0.0.0",
  "1e1",
  "\u3002",
  "a\u3002b",
  "\u00df",
  "ab\u200bcd",
  "a\u2028b",
  "1.2.3.0x1",
  "0x100000000",
  "4294967295",
  "4294967296",
  "1.0x1000000",
  "255.255.255.255",
  "0xff.0xff.0xff.0xff",
  "[]",
  "[::]",
  "[:::1]",
  "[1:2:3:4:5:6:7:8]",
  "[1:2:3:4:5:6:7:8:9]",
  "[::1.2.3.4]",
  "[0:0:0:0:0:0:0:1]",
  "[g::1]",
  "[12345::]",
  "[::%25eth0]",
  "[1::]",
  "[1:]",
  "[:1]",
  "[::1.2.3]",
  "[::01.2.3.4]",
  "[v1.x]",
];

const TAILS = ["", "/", "/p", "?q", "#f", "/a b", "\\p", "/%zz"];

const SPECIALS = [
  "javascript:alert(1)",
  "data:x",
  "mailto:a",
  "ftp://x",
  "file:///x",
  "ws://x",
  "blob:https://x",
  "/x",
  "x",
  "./x",
  "../x",
  "?q",
  "#f",
  "",
  "  ",
  "/\\x",
  "\\x",
  "\\\\x",
  "//x",
  "/x//y",
  "/..//x",
  "a:b",
  "1a:b",
  "a1:b",
  "+a:b",
  "a+b:c",
  "http://",
  "https://",
  "http:///",
  "https:////",
  "http:/x",
  "http:x",
  "https:x",
  "HTTP://X",
  "  https://x  ",
  "\u0000https://x",
  "\u0001\u001fhttps://x",
  "https://x\u0000",
  "https:\t//x",
  "ht\ntps://x",
  "h\x00ttps://x",
  "\u2028https://x",
  "\ufeffhttps://x",
  "\u00a0https://x",
  "https://x y",
  "https://x%20y",
  "https://x\u00a0y",
  "https://\u00a0x",
  "https://x/\u0000",
  "//",
  "/",
  "\\/x",
  "/\\x",
  "\\\\",
  " /\\x",
  " //x",
  "\t//x",
  "/\t/x",
  "/\n\\x",
];

const RANDOM_CHARS = Array.from("httpsHTTPS:/\\.@[]#?% \t\n\r\x00\x01\x1f\x7f\xa0a1xX");
const RANDOM_COUNT = 500;
const RANDOM_SEED = 1;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildInputs(): string[] {
  const out: string[] = [];
  for (const base of BASE) {
    for (const host of HOSTS) {
      for (const tail of TAILS.slice(0, 4)) {
        out.push(base + host + tail);
      }
    }
  }
  const rand = mulberry32(RANDOM_SEED);
  for (let i = 0; i < RANDOM_COUNT; i++) {
    const n = Math.floor(rand() * 13);
    let sample = "";
    for (let j = 0; j < n; j++) {
      sample += RANDOM_CHARS[Math.floor(rand() * RANDOM_CHARS.length)];
    }
    out.push(sample);
  }
  for (const special of SPECIALS) {
    out.push(special);
  }
  return out;
}

const root = join(import.meta.dir, "..");
const outPath = join(root, "fixtures", "ruling", "url-corpus.json");
const corpus = buildInputs().map((url) => ({ url, ts: isSafeUrl(url) }));
mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(corpus, null, 2)}\n`);
console.log(corpus.length);
