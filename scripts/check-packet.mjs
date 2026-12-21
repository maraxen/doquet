// Print loadPacket(...).ok for a JSON packet file. Always exits 0.
import { readFileSync } from "node:fs";
import { loadPacket } from "../src/ruling/v2/load.ts";

const file = process.argv[2];
const raw = JSON.parse(readFileSync(file, "utf8"));
process.stdout.write(`${loadPacket(raw).ok}\n`);
