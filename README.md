# doquet

Owner-ruling card UI (the HITL ruling workbench).
Exports:

- `doquet/ruling`: `src/ruling/index.ts` (types, blind and triage filters, word diff, channels, channel factory)
- `doquet/ruling/components/*`: Svelte components in `src/ruling/components/`
- `doquet/styles/*`: `src/styles/{tokens,fonts,ruling}.css`

The channel factory reads and writes the `cisternal_rulings` collection, which is the collection the cisternal ruling importer reads.

Fonts live in `public/assets/fonts/` (OFL, see `OFL.txt`). Fixtures for the tests live in `fixtures/ruling/`.

## Install

JavaScript:

    bun add git+https://github.com/maraxen/doquet.git#v0.1.0

Python:

    uv add "doquet @ git+https://github.com/maraxen/doquet.git@v0.1.0#subdirectory=python"

## Packet contract

A page carries its data in one tag:

    <script type="application/json" id="mrx-ruling-packet">{...}</script>

The JSON is escaped so it cannot close the tag: `<`, `>` and `&` are written as `\u003c`, `\u003e` and `\u0026`. `doquet.shell.inject_packet` does this on the Python side.

A packet has an `epistemic_mode`:

- `blind`: the reviewer rules without seeing any prior judgement. The packet may not contain judge fields (the `FORBIDDEN_SHOW_KEYS` set); `assert_blind_safe` refuses one that does. The schema requires `triage_meta` to be null on blind items, so the flags below never reach a blind packet.
- `triage`: the reviewer sees prior findings and acts on them. Extra display and behaviour data goes in each item's `triage_meta`.

Three optional `triage_meta` flags control behaviour. `adapter` is display and filter text only and never changes behaviour.

- `batch_kind`: `"promote_relayed"`, `"ack"` or `"classify"`. Without it the item cannot be batched. `promote_relayed` allows an ack, or a relayed item with exactly one candidate; `ack` allows an ack; `classify` allows a classify answer.
- `needs_quote`: show the verbatim-quote control.
- `flow_lock`: show the lock controls (quote, reviewed, candidate).

## Python API

`doquet` (package `python/doquet/`) exposes:

- `inject_packet(html, packet)`: place a packet into the `mrx-ruling-packet` tag of a shell page, after the blind-safety check.
- `standalone_page(packet)`: the self-contained ruling page with the packet injected.
- `shell_dir(target)`: directory of the prebuilt shell for `"artifact"`, `"site"` or `"standalone"`.
- `assert_blind_safe(packet)`: refuse a packet whose `epistemic_mode` is not `"blind"` or `"triage"`, or a blind packet that would expose judge data.
- `PacketError`: the `ValueError` subclass raised for a refused packet.

## Using the TypeScript exports

The exports are raw `.ts` and `.svelte` files, not a prebuilt bundle. A consumer needs `svelte` ^5.46.4 as a peer dependency and a TypeScript-aware bundler (for example Vite with the Svelte plugin).

## Limitations

Two tabs ruling the same item at once: the last write wins on the server. The losing tab shows "Another tab changed N item(s)".

## Tests

Run each file once; do not run a whole suite at once.

    bun install
    bun test tests/ruling-channels.test.ts
    bun test tests/ruling-triage-ui.test.ts
    bun test tests/ruling-blind-isolation.test.ts
    bun test tests/shell-build.test.ts

`tests/shell-build.test.ts` rebuilds the shells and compares them with the committed ones, so it needs write access to `node_modules/.vite-temp` (outside a sandbox). After changing `src/`, run `bun run build:shell` to refresh `python/doquet/shell/`.

Python:

    cd python && .venv/bin/python -m pytest tests/test_shell.py -q -p no:cacheprovider
