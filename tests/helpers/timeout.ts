// Loaded for every test file through bunfig.toml. bun's default per-test
// timeout is 5 seconds, which is too short on a busy machine; a hung test
// still fails, just after 20 seconds.
import { setDefaultTimeout } from "bun:test";

setDefaultTimeout(20_000);
