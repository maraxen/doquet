# doquet

Owner-ruling card UI (the HITL ruling workbench).
Exports:

- `doquet/ruling`: `src/ruling/index.ts` (types, blind and triage filters, word diff, channels, channel factory)
- `doquet/ruling/components/*`: Svelte components in `src/ruling/components/`
- `doquet/ui`: `src/ui/index.ts` (helpers for the card layout and the `FeedTab` type)
- `doquet/ui/components/*`: `FeedHost`, `FeedCard`, `StackCard` and `TabBar` in `src/ui/components/`
- `doquet/styles/*`: `src/styles/{tokens,fonts,ui,ruling}.css`

The channel factory reads and writes the `cisternal_rulings` collection, which is the collection the cisternal ruling importer reads.

Fonts live in `public/assets/fonts/` (OFL, see `OFL.txt`). Fixtures for the tests live in `fixtures/ruling/`.

## Install

JavaScript:

    bun add git+https://github.com/maraxen/doquet.git#v0.3.1

Python:

    uv add "doquet @ git+https://github.com/maraxen/doquet.git@v0.3.1#subdirectory=python"

## Packet contract

A page carries its data in one tag:

    <script type="application/json" id="mrx-ruling-packet">{...}</script>

The JSON is escaped so it cannot close the tag: `<`, `>` and `&` are written as `\u003c`, `\u003e` and `\u0026`. `doquet.shell.inject_packet` does this on the Python side.

A packet has an `epistemic_mode`:

- `blind`: the reviewer rules without seeing any prior judgement. The packet may not contain judge fields (the `FORBIDDEN_SHOW_KEYS` set); `assert_blind_safe` refuses one that does. On blind packets `subject_key`, `client_id_map` and `packet_salt` are refused anywhere in the packet (every top-level key, sheet items and saved answers), in any casing. The schema requires `triage_meta` to be null on blind items, so the flags below never reach a blind packet.
- `triage`: the reviewer sees prior findings and acts on them. Extra display and behaviour data goes in each item's `triage_meta`.

Three optional `triage_meta` flags control behaviour. `adapter` is display and filter text only and never changes behaviour.

- `batch_kind`: `"promote_relayed"`, `"ack"` or `"classify"`. Without it the item cannot be batched. `promote_relayed` allows an ack, or a relayed item with exactly one candidate; `ack` allows an ack; `classify` allows a classify answer.
- `needs_quote`: show the verbatim-quote control.
- `flow_lock`: show the lock controls (quote, reviewed, candidate).

### Optional display fields

These change only what the reader sees. None of them changes what is submitted.

- `title` (packet): the page heading. Without it the page uses its default heading ("Calibration Workbench" on blind pages, "Triage & Audit Workbench" on triage pages). Blind pages show `title` and `labels` as written, so neither may give away a prior judgement.
- `labels` (on an answer): raw value to button text. The submitted value is always the raw one. Without a label, the button shows the raw id with underscores as spaces and a capital first letter. A binary answer of exactly `present` and `absent` keeps its built-in wording ("Yes, defect present", "No, absent"). `labels` has no effect on tags and conflict_choice answers.
- `sheet_items` and `sheet_only` (on the packet): listed under the queue as text, never ruled on the page.
- `swipe` picks the swipe direction's choice. `irreversible` keeps a choice from being styled as the primary one.

An ack answer with one label and one unlabelled action:

```json
{
  "kind": "ack",
  "actions": ["ack", "promote_to_spec"],
  "labels": { "ack": "Seen, no action" }
}
```

The first button reads "Seen, no action". The second reads "Promote to spec", from its raw id.

## Packet v2

A doquet/2 packet names `"schema": "doquet/2"` and carries one card tree per item. Bindings use `{"@path": "..."}`. v1 packets still load through the translator; the field map is in `src/ruling/v2/TRANSLATOR_MAP.md`.

A ruling may set `note` to `"none"`, `"optional"` or `"required"`. Ack, approve and choice rulings may also set `note_required_for` to the action or choice values that need a non-blank note. The page shows the note field whenever that list is non-empty, labels it with the matching button text, and refuses to save a listed action until the note is filled. `note: "required"` still means every action. `note: "none"` with a non-empty list is refused. A conflict ruling may set `candidates` to earlier rulings (`ruling_id`, `verdicts`, optional `rewrite` or `owner_rewrite`). The conflict card lists each candidate with a Promote candidate button that saves `{tags, promoted_from_ruling_id}` and the candidate rewrite. Blind packets refuse a conflict ruling that carries candidates.

```json
{
  "schema": "doquet/2",
  "epistemic_mode": "triage",
  "catalog": "https://github.com/maraxen/doquet/catalogs/ruling/v1",
  "a2ui_version": "1.0",
  "packet_id": "pkt-readme-v2",
  "items": [
    {
      "item_id": "note-1",
      "inputs_sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "facets": { "deck": "demo", "surface": "prose" },
      "ruling": {
        "kind": "choice",
        "choices": [
          { "value": "keep", "label": "Keep", "key": "y" },
          { "value": "revise", "label": "Revise", "key": "n" }
        ]
      },
      "data": {
        "item": {
          "title": "A synthetic note",
          "body": "The river is quiet today."
        },
        "agent": { "suggested": "keep" }
      },
      "card": [
        {
          "id": "root",
          "component": "Card",
          "title": { "@path": "/item/title" },
          "children": ["body", "reveal"]
        },
        {
          "id": "body",
          "component": "Text",
          "text": { "@path": "/item/body" }
        },
        {
          "id": "reveal",
          "component": "Reveal",
          "when": { "@call": "isRuled" },
          "child": "suggestion"
        },
        {
          "id": "suggestion",
          "component": "Suggestion",
          "value": { "@path": "/agent/suggested" },
          "text": "Suggested: keep"
        }
      ]
    }
  ]
}
```

## The card layout (`doquet/ui`)

The ruling pages are built on a few pieces that know nothing about rulings, so other apps can use them:

- `FeedHost`: the page frame. The content comes first, then the tabs. On a phone the tabs float at the bottom with a search button, and search opens as a bottom sheet. On a wider screen the tabs sit under the content, and search opens as a panel.
- `FeedCard`: one card in a list. A select button wraps the row, and the current card shows its `choices` under it.
- `StackCard`: the one card that is up now, in the stack view. It reports left and right swipes to `onSwipe`, and a swipe that starts in a text field does nothing.
- `TabBar`: the tabs, used by `FeedHost`.

```svelte
<script lang="ts">
  import FeedHost from "doquet/ui/components/FeedHost.svelte";
  import StackCard from "doquet/ui/components/StackCard.svelte";
  import "doquet/styles/fonts.css";
  import "doquet/styles/tokens.css";
  import "doquet/styles/ui.css";
</script>

<FeedHost tabs={[{ key: "now", label: "Now" }, { key: "done", label: "Done" }]} {activeTab} {onTab} {narrow}>
  <StackCard onSwipe={(direction) => …}>…</StackCard>
</FeedHost>
```

The page decides what is counted. A tab shows a count only when it is given one, and there is a search button only when a `tools` snippet is passed. `ui.css` styles these pieces. `ruling.css` adds only the ruling parts (progress, verdict buttons), so a page outside doquet imports `fonts.css`, `tokens.css` and `ui.css`. `fonts.css` loads the fonts from `/assets/fonts/`, so copy `public/assets/fonts/` there.

## Python API

`doquet` (package `python/doquet/`) exposes:

- `inject_packet(html, packet)`: place a packet into the `mrx-ruling-packet` tag of a shell page, after the blind-safety check.
- `standalone_page(packet)`: the self-contained ruling page with the packet injected.
- `shell_dir(target)`: directory of the prebuilt shell for `"artifact"`, `"site"` or `"standalone"`.
- `assert_blind_safe(packet)`: refuse a packet whose `epistemic_mode` is not `"blind"` or `"triage"`, or a blind packet that would expose judge data.
- `PacketError`: the `ValueError` subclass raised for a refused packet.
- `RULING_V2_SCHEMA_PATH`: path of the v2 packet schema.
- `validate(packet)` (`doquet.v2`): return the `Problem` list for a v2 packet. An empty list means the packet is accepted.
- `Problem` (`doquet.v2`): one refused check, with `code`, `path` and `message`.

### Building v2 packets

`doquet.v2` builds a `doquet/2` packet. `packet()` fills the envelope and refuses a packet the validator would reject.

```python
import json

from doquet.v2 import Bind, Card, Text, card, choice, item, packet

built = packet(
    mode="triage",
    packet_id="pkt-readme-builder",
    items=[
        item(
            item_id="note-1",
            # A real producer passes the sha256 of the item's inputs.
            inputs_sha256="aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            ruling=choice(["keep", "revise"]),
            card=card(
                Card(
                    title=Bind("/item/title"),
                    children=[Text(text=Bind("/item/body"))],
                )
            ),
            data={
                "item": {
                    "title": "A synthetic note",
                    "body": "The river is quiet today.",
                }
            },
        )
    ],
)
print(json.dumps(built))
```

## Using the TypeScript exports

The exports are raw `.ts` and `.svelte` files, not a prebuilt bundle. A consumer needs `svelte` ^5.46.4 as a peer dependency and a TypeScript-aware bundler (for example Vite with the Svelte plugin).

## Limitations

Two tabs ruling the same item at once: the last write wins on the server. The losing tab shows "Another tab changed N item(s)".

Blind checks refuse known agent-output field names (`suggested`, `suggested_action`, `suggested_label`, `predicted`, `predicted_value`, `agent_guess`, and the rest of `FORBIDDEN_SHOW_KEYS`); producers must not put agent output under other names.

## Tests

Run each file once; do not run a whole suite at once.

    bun install
    bun test tests/ruling-channels.test.ts
    bun test tests/ruling-choices.test.ts
    bun test tests/ruling-queue-groups.test.ts
    bun test tests/ruling-triage-ui.test.ts
    bun test tests/ruling-blind-isolation.test.ts
    bun test tests/ruling-review-fixes.test.ts
    bun test tests/ruling-verdicts.test.ts
    bun test tests/ruling-layout.test.ts
    bun test tests/ruling-enter-focus.test.ts
    bun test tests/shell-build.test.ts
    bun test tests/v2-load.test.ts
    bun test tests/v2-blind.test.ts
    bun test tests/v2-catalog.test.ts
    bun test tests/v2-render.test.ts
    bun test tests/v2-shell.test.ts
    bun test tests/v2-views.test.ts
    bun test tests/v2-answers.test.ts
    bun test tests/v2-translate.test.ts
    bun test tests/v2-reveal-after.test.ts
    bun test tests/v2-readme-packet.test.ts
    bun test tests/v2-size-gate.test.ts

`tests/shell-build.test.ts` rebuilds the shells and compares them with the committed ones, so it needs write access to `node_modules/.vite-temp` (outside a sandbox). After changing `src/`, run `bun run build:shell` to refresh `python/doquet/shell/`.

Python:

    uv run --directory python pytest tests/test_shell.py
    uv run --directory python pytest tests/test_packet_v2.py

## Changes

### 0.3.1

- A conflict ruling may list `candidates`. The conflict card shows each earlier ruling and a Promote candidate button that saves `{tags, promoted_from_ruling_id}` with that candidate's rewrite.
- Ack, approve and choice rulings may set `note_required_for`. A listed action with a blank note is not saved, on buttons, keys, swipe, list, board and batch.
- v1 `conflict_choice` packets regain promote: the translator copies `answer.candidates`, or `triage_meta.relayed_candidates` when the answer has none.

### 0.3.0

- Python `doquet.v2` builds packets, items, views and cards from the generated catalog components (`Card`, `Text`, `Reveal`, `Suggestion` and others). See "Building v2 packets".
- `doquet.v2.validate` returns the same accept or refuse verdicts as the page loader. Shared test packets checked by both cover both sides.
- The producer-side URL check never accepts a URL the page would refuse. On unusual hosts it may refuse a URL the page would allow.
- Python refuses data nested deeper than about 1000 levels, which the page may accept.
- Ruling helpers (`ack`, `approve`, `binary`, `choice`, `classify`, `conflict`, `preview`, `tags`) emit v2 rulings with the same saved answers as before.
- A preview ruling may set `read_only` so the page disables Copy.
- `RULING_V2_SCHEMA_PATH` points at the v2 packet schema.
- `inject_packet` and `standalone_page` now refuse any v2 packet the validator refuses, including some the page itself accepts (for example link URLs with non-ASCII host names or a `user@` part). Producers that relied on 0.2.0 accepting those must change them. `PacketError` messages now read `"<code>: <message> (<n> problem[s])"`.
- Fixed: a translated v1 classify packet without `options` now saves `{classification}`, as v1 did.

### 0.2.0

- Packet v2: a `doquet/2` packet carries `packet_id` and one card tree per item, built from A2UI components in the ruling catalog (`Card`, `Text`, `Reveal`, `Suggestion` and others), with values bound by `{"@path": "..."}`. See "Packet v2".
- v1 packets still load: a translator maps them to v2 and keeps the packet-derived text the v1 page showed (`src/ruling/v2/TRANSLATOR_MAP.md`). A malformed packet reports an error instead of throwing.
- Views: stack (one card at a time), list and board. Undo and saves apply only after the channel accepts them.
- The triage and blind workbenches are retired. Carried over: the sheet list, batch rulings, filters and search, the editor link, the key legend, paging, and the offline `labels.json` download.
- `inject_packet` and `standalone_page` accept v1 and v2. A blind packet that would show agent data is refused with `PacketError` before any page is built.
- Payload and wire: the v2 schema is new; saved answers for v1 packets are unchanged from 0.1.2.
- The artifact JS bundle is 211,640 B (0.1.2: 165,647 B).

### 0.1.2

- A new look in a new palette, in light and dark, with Roboto Flex in place of IBM Plex Sans. Every colour, radius, size and motion value is a token, and every text colour passes 4.5:1.
- On a phone (under 1024 px wide) the page is a feed: a count headline, progress, and the items of one tab, with a floating toolbar for To rule, Later, Done and search. An item opens full screen with a back button.
- On a wider screen: a floating rail with the tabs, search and page controls, the feed, and the open item.
- The selected card shows its source and full text, with compact verdict buttons. The open item shows large verdict buttons. When an item's `answer.swipe.right` is set, that verdict is primary and leads in the brand gradient, unless it is irreversible.
- Items that need more than one tap (tags, a rewrite, a quote, a repin) show Open instead of verdict buttons.
- Active filters show as a count on the search button while the filters are closed.
- Ruling an item under Later or Done moves to the next item in that tab.
- Motion is off under `prefers-reduced-motion`. Touch targets are at least 44 px.
- The standalone page inlines the variable font, so it is about 240 KB larger.
- No packet, payload or wire change.

### 0.1.1

- The chosen verdict shows in the queue and on the answer buttons.
- Button text is readable. `labels` sets it per answer, and a raw id with no label is humanised.
- The queue is grouped into To rule, Decide later and Done.
- The page is split into separate areas, and the filters can be folded away.
- Sheet-only items are listed under the queue.
- The offline triage page offers a `labels.json` download.
- "Skip" and "Can't tell (skip)" now read "Decide later".
- Binary answers other than `present` and `absent` show their own value or label, not "Yes, defect present".
- Fixed: Enter on a focused button, summary or link saved the ruling instead of using that control.
- Fixed: a saved answer was not shown after the page was reopened.
- Fixed: focus stayed on the previous item's button after moving to another item, so Enter acted on the wrong item.
- Fixed: re-ruling restores the saved quote, reviewed and candidate text and the chosen figure.
- Fixed: items ruled in a batch stayed under Decide later; preview items no longer count in "N to rule".
- Blind packets with `subject_key`, `client_id_map` or `packet_salt` at any depth are refused, in both the Python and browser gates.
- A blind packet refused for a judge key, identity key or leak shows one neutral sentence in the banner, with no key or path. A malformed item, a malformed packet or a mode mismatch still shows its own message.
- A saved figure that is no longer a candidate is shown as unavailable and is not replaced by another figure.
- Fixed: the title was dropped on the local-server blind page.
- Fixed: a half-written note could be saved on a different item after a search or filter change.
- Fixed: shift-click range selection after a ruling.

### 0.1.0

- First release.
