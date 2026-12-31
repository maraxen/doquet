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

    bun add git+https://github.com/maraxen/doquet.git#v0.7.0

Python:

    uv add "doquet @ git+https://github.com/maraxen/doquet.git@v0.7.0#subdirectory=python"

## Packet contract

A page carries its data in one tag:

    <script type="application/json" id="mrx-ruling-packet">{...}</script>

The JSON is escaped so it cannot close the tag: `<`, `>` and `&` are written as `\u003c`, `\u003e` and `\u0026`. `doquet.shell.inject_packet` does this on the Python side.

A packet must set `"schema": "doquet/2"`. The loader and `inject_packet` refuse any other schema. A packet with `"schema_version": "ruling.v1"`, or with no `schema` and an `items` list, is refused with: `ruling.v1 packets are no longer supported; doquet 0.3.x is the last release that reads them. See https://github.com/maraxen/doquet#moving-from-rulingv1`

Required fields: `schema`, `epistemic_mode`, `catalog`, `a2ui_version`, `packet_id`, `items`. `catalog` must be `https://github.com/maraxen/doquet/catalogs/ruling/v1`. `a2ui_version` must be `"1.0"`. `packet_id` must be a non-empty string. Each item needs `item_id`, `inputs_sha256`, `ruling`, `data` and `card`. Every card needs a node with id `root`.

A packet has an `epistemic_mode`:

- `blind`: the reviewer rules without seeing any prior judgement. The packet may not contain judge fields (the `FORBIDDEN_SHOW_KEYS` set); `assert_blind_safe` refuses one that does. On blind packets `subject_key`, `client_id_map` and `packet_salt` are refused anywhere in the packet (every top-level key, sheet items and saved answers), in any casing. Blind checks compare the forbidden, identity and top-level names with capitals and separators ignored, so `suggestedLabel`, `suggested-label` and `suggested label` are refused like `suggested_label`. Plurals such as `tags` and `verdicts` are not affected. The separators are ASCII punctuation and spaces, plus U+2010 to U+2015 and U+2212. Only the exact names `quote` and `note` (capitals aside) are exempt inside a saved answer's `answer` object. A near miss such as `quo-te` is refused as a near miss of `quote`; `no-te` is not a forbidden name and is accepted. Item ids, tag names and option values are data and keep the exact match: the keys of `revs`, `answers` and `saved_answers`, a saved answer's `answer.tags`, and an item's `ruling.labels` are compared exactly, so an item called `finding-id` is accepted. In `answers` and `saved_answers` an item id may even be a forbidden name such as `source`; in the other places it may not. Keys nested below those objects are still checked loosely. Blind packets also refuse a non-empty `data.agent`, facet keys other than `deck`, `surface`, `adapter` and `feature`, top-level `seed`, and a non-empty `waivers` (any casing or separators). A blind packet also refuses a prefilled answer: an item's `ruling.default_verdicts` (in v1 items, `answer.default_verdicts`) when it is present at all, an empty object included, and `ruling.default_rewrite` (`answer.default_rewrite` in v1) when it has text, because the page would select them when it opens. Null and absent are allowed. The forbidden list includes `predicted_label`, `judge_reason`, `model_verdict`, `prior_verdict`, `suggested_answer`, `suggestion_text` and `agent_suggestion`, with the same loose match. On a blind page the quote, reviewed and candidate boxes start empty: they fill only from the reviewer's own saved answer, never from `data.item` or `data.agent`, although a card may still show those values as text. A saved answer in `answers` or `saved_answers` whose `epistemic_mode` is present, not null and not exactly `blind` is refused. The page cannot tell who wrote a saved answer without a mode, so builders must send only the reviewer's own saved answers. Triage packets are not checked this way.
- `triage`: the reviewer sees prior findings and acts on them.

Each item's `ruling.kind` is one of `choice`, `tags`, `conflict`, `ack`, `approve` or `preview`. A `choice` ruling needs a non-empty `choices` list with string `value` and `label`. A `tags` ruling needs non-empty `tags` and `severities`. Optional fields on the ruling control behaviour:

- `batch_kind`: `"promote_relayed"`, `"ack"` or `"classify"`. An item with no batch kind is not batched. `ack` batches only an ack ruling. An ack can be selected for batch at any workflow status except conflict, confirmed or acked, when it has at most one relayed candidate. `classify` batches only a classify choice: a choice ruling that does not set both `positive` and `negative`. `promote_relayed` batches an item that is not yet ruled whose `data.agent.triage_meta.workflow_status` is absent or "relayed", whatever its kind, except a conflict ruling with `note: "required"`. Items set aside for later are included. `data.agent.triage_meta.batch_kind` wins over the ruling's when both are set.
- `needs_quote`: on an `ack` ruling, show the verbatim-quote control.
- `flow_lock`: on an `approve` ruling, show the lock controls (quote, reviewed, candidate). `doquet.v2.approve()` has no argument for it, so set `ruling["flow_lock"] = True` on the returned dict.
- Swipe and the primary button:
  - A choice's own `swipe` (`"left"` or `"right"`) is what a stack swipe saves.
  - A right swipe with no right choice saves nothing. A left swipe with no left choice skips the item (Decide later). That holds for a choice ruling and for the other kinds.
  - The ruling's `swipe.right` names the primary button on choice, ack and approve. Without it, a choice whose own swipe is `"right"` is primary.
  - The ruling's `swipe` makes no gesture for a choice ruling.
  - A stack swipe counts only for a one-finger touch or a pen drag.
- `candidates` on an `approve` ruling: when the list is empty and `graduate_to_figure` is one of its actions, the `graduate_to_figure` button is disabled and the card says "No figure to choose from."
- `irreversible` stops the choice from being styled as primary and gives its button the warning colours. It does not stop a swipe or a key from saving it.

### Optional display fields

These change only what the reader sees. None of them changes what is submitted.

- `title` (packet): the page heading. Without it the page uses its default heading ("Calibration Workbench" on blind pages, "Triage & Audit Workbench" on triage pages). Blind pages show `title` and `labels` as written, so neither may give away a prior judgement.
- `labels` (on an `ack` or `approve` ruling): raw value to button text. The submitted value is always the raw one. Without a label, the button shows the raw id with underscores as spaces and a capital first letter. A `choice` ruling uses each choice's own `label`. A binary helper of exactly `present` and `absent` keeps its built-in wording ("Yes, defect present", "No, absent") when it writes those choice labels. `labels` has no effect on `tags` and `conflict` rulings.
- `sheet_items` (on the packet): entries are `{item_id, text}` and are listed under the queue as text, never ruled on the page. `sheet_only` is a list of ids and is not shown; the page says how many items need the offline sheet, using the longer of the two lists.

An ack ruling with one label and one unlabelled action:

```json
{
  "kind": "ack",
  "actions": ["ack", "promote_to_spec"],
  "labels": { "ack": "Seen, no action" }
}
```

The first button reads "Seen, no action". The second reads "Promote to spec", from its raw id.

## Packet v2

A doquet/2 packet names `"schema": "doquet/2"` and carries one card tree per item. Bindings use `{"@path": "..."}`.

A ruling may set `note` to `"none"`, `"optional"` or `"required"`. Ack, approve and choice rulings may also set `note_required_for` to the action or choice values that need a non-blank note. The page shows the note field whenever that list is non-empty, labels it with the matching button text, and refuses to save a listed action until the note is filled. `note: "required"` still means every action. `note: "none"` with a non-empty list is refused. Ack and approve rulings may set `fields_required_for`, an object that maps each action value to the boxes it needs: `"quote"`, `"reviewed"` or `"candidate"`. An ack ruling may list only `"quote"`. An action that needs no box may be left out or given `[]`. When this key is present, the card shows only the boxes that some action lists, as Quote, Version reviewed and Option chosen, and `needs_quote` and `flow_lock` no longer choose the boxes. Each label says which actions need that box. A listed action is not saved while one of its boxes is blank or holds only spaces. The saved answer keeps values only from the boxes shown. A card that lists any box cannot be selected for a batch action, and a batch save or relayed promotion that includes one saves nothing. A conflict ruling may set `candidates` to earlier rulings (`ruling_id`, `verdicts`, optional `rewrite` or `owner_rewrite`). The conflict card lists each candidate with a Promote candidate button that saves `{tags, promoted_from_ruling_id}` and the candidate rewrite. Blind packets refuse a conflict ruling that carries candidates.

A choice option may set `detail`, a non-blank string shown as a second, smaller line under its label, for example its cost: `{"value": "keep", "label": "Keep", "detail": "About two hours"}`. The detail is display text and is never saved, and a packet without it is unchanged. In Python, pass `detail` in an option or use `details`, as in `choice(["keep", "revise"], details={"keep": "About two hours"})`; `classify()` and `binary()` take `details` too. Blind packets may carry it too. Producers of blind pages should use the same fixed text on every card and leave out anything an agent suggested, because a detail that varies by card can sway a reviewer as a label can.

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

- `FeedHost`: the page frame. `tabsAt` says where the tabs sit: `"bottom"` (the default) puts them after the content, floating on a phone; `"top"` is a bar above the content that stays in view; `"side"` is a column on the left that stays in view. Search opens as a bottom sheet when `narrow` is set and as a panel otherwise, inside the column for `"side"`. Changing `tabsAt` does not rebuild the content.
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

`doquet/ui` also exports the helpers the ruling pages use to follow the window: `initialTabsAt(matchMedia)` and `watchTabsAt(onChange)` give `"bottom"` under 600 px, `"top"` from 600 px and `"side"` from 1024 px, and `tabsAtForWidth(width)` does the same for a number. `initialNarrow` and `watchNarrow` still switch at 1024 px.

The page decides what is counted. A tab shows a count only when it is given one, and there is a search button only when a `tools` snippet is passed. `ui.css` styles these pieces. `ruling.css` imports it and adds the ruling parts (progress, verdict buttons). A page without rulings imports `fonts.css`, `tokens.css` and `ui.css`. `fonts.css` loads the fonts from `/assets/fonts/`, so copy `public/assets/fonts/` there.

## Python API

`doquet` (package `python/doquet/`) exposes:

- `inject_packet(html, packet)`: place a packet into the `mrx-ruling-packet` tag of a shell page, after the blind-safety check.
- `standalone_page(packet)`: the self-contained ruling page with the packet injected.
- `shell_dir(target)`: directory of the prebuilt shell for `"artifact"`, `"site"` or `"standalone"`.
- `assert_blind_safe(packet)`: refuse a packet whose `epistemic_mode` is not `"blind"` or `"triage"`, or a blind packet that would expose judge data.
- `PacketError`: the `ValueError` subclass raised for a refused packet.
- `RULING_V2_SCHEMA_PATH`: path of the v2 packet schema. The schema checks structure only and has no blind-mode rules. Those are in `assert_blind_safe`, `inject_packet`, `doquet.v2.validate` and the page loader, which refuse known agent-output field names (see Limitations).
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

Blind checks refuse known agent-output field names (`suggested`, `suggested_action`, `suggested_label`, `predicted`, `predicted_value`, `agent_guess`, and the rest of `FORBIDDEN_SHOW_KEYS`), with capitals and separators ignored as described under blind mode; producers must not put agent output under other names.

## Tests

Run each file once; do not run a whole suite at once. CI runs every file separately on each pull request and before a release is published.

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
    bun test tests/v2-reveal-after.test.ts
    bun test tests/v2-readme-packet.test.ts
    bun test tests/v2-size-gate.test.ts

`tests/shell-build.test.ts` rebuilds the shells and compares them with the committed ones, so it needs write access to `node_modules/.vite-temp` (outside a sandbox). After changing `src/`, run `bun run build:shell` to refresh `python/doquet/shell/`.

Python:

    uv run --directory python pytest tests/test_shell.py
    uv run --directory python pytest tests/test_packet_v2.py

## Changes

### 0.7.0

- Ruling pages use the screen. From 1024 px the tabs and search stay in view in a column on the left, the page may grow to 1360 px, and boards use the full width. From 600 to 1023 px the tabs are in a bar at the top. The phone layout does not change. Answer buttons go to one column when their card is narrow.
- `FeedHost` takes `tabsAt`. Without it, it looks as before. `TabBar` has a new variant, `"bar"`.
- Keyboard focus is kept when search closes and when the window changes size. Closing search does not scroll the page.
- **Blind packets are checked more strictly, so some that were accepted before are refused now:**
  - Forbidden names are compared with capitals and separators ignored: `suggestedLabel` and `suggested-label` are refused like `suggested_label`. Item ids, tag names and option values keep the exact match. Plurals such as `verdicts` are still accepted.
  - `predicted_label`, `judge_reason`, `model_verdict`, `prior_verdict`, `suggested_answer`, `suggestion_text` and `agent_suggestion` are forbidden. If you keep a copy of `FORBIDDEN_SHOW_KEYS`, add them.
  - `ruling.default_verdicts` (also an empty object) and a non-empty `ruling.default_rewrite` are refused, because they fill in the answer before the reviewer starts.
  - A saved answer whose `epistemic_mode` is set to anything but `blind` is refused.
- On a blind page the quote, reviewed and candidate boxes start empty and hold only what the reviewer types or saved. A blind `flow_lock` or `needs_quote` ruling can therefore be saved with empty boxes; name the boxes in `fields_required_for` to require them.

### 0.6.0

- A choice option may carry `detail`: a second, smaller line under its label, such as its cost. It is display text and is not saved. A blank or non-string `detail` is refused with `bad_ruling`. `choice()`, `classify()` and `binary()` in Python take `details={value: text}`, and a key that names no option raises `ValueError`.
- Blind checks refuse a forbidden key disguised with spaces, control characters or blank Braille (U+2800). A key that was accepted before only because of one of those characters is now refused. Python and TypeScript strip the same characters.

### 0.5.0

- New exports `doquet/ui` and `doquet/ui/components/*`: the card layout without anything about rulings. See "The card layout".
- **Breaking if you import the components:** `doquet/ruling/components/FeedCard.svelte` and `TabBar.svelte` moved to `doquet/ui/components/`. `FeedCard` no longer takes `item` or `blind`, its `verdicts` snippet is now `choices`, and its button no longer has the class `wb-queue-item-btn` (pass it as `buttonClass`). Pass `identity={null}` on a blind page. A `TabBar` tab takes `label` instead of `tab`. Its default accessible name is now "Sections"; pass `label="Ruling sections"` for the old one.
- On a phone, the search sheet takes focus when it opens and gives it back when it closes.
- Ruling keys do nothing while the keyboard shortcuts dialog is open, and the dialog holds the focus. Before, a key could save an answer on the card behind it.
- On a blind page, when the items the server sends match nothing in the packet, the page shows an error instead of an empty queue.
- Blind checks also refuse a forbidden key that hides an invisible character such as U+034F, U+FE0F or U+3164.
- A packet with too many items is refused without checking each item. A card with too many nodes gets no further structure checks.
- `inject_packet` measures the 64 MiB limit after HTML escaping, so a packet just under the limit with many `<`, `>` or `&` may now be refused.

### 0.4.1

- Ack and approve rulings may set `fields_required_for` to name the boxes each action needs. The card shows only those boxes and does not save an action while one of them is blank.
- A card that lists any box cannot be selected for a batch action. A batch save or relayed promotion that includes one saves nothing.
- An approve ruling with an empty `candidates` list disables `graduate_to_figure` and says there is no figure to choose from, when `graduate_to_figure` is one of its actions.
- The Python `ack()` and `approve()` helpers accept `fields_required_for`.

### 0.4.0

- Old packets are refused in both the page loader and the Python package.
- `loadPacket` no longer returns a `translated` field.
- `RULING_SCHEMA_PATH` is removed. `RULING_V2_SCHEMA_PATH` still points at the doquet/2 schema.
- A server reply is loaded from its embedded doquet/2 packet, and refused when the reply's mode differs from that packet's mode.
- A stack swipe counts only for touch and pen.
- Card titles are larger and heavier than body text. Quote, reviewed, candidate and note fields stack in one column. A read-only preview can now copy its command.
- `read_only` on a preview ruling is accepted and has no effect on the page.
- A swipe saves nothing when a second touch or pen pointer is down, or when the card changed during the swipe.

### Moving from ruling.v1

Build new packets with `doquet.v2`. Stay on 0.3.x if you still need to read old packets. Pages that were already built keep working.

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
- v1 packets still loaded: a translator mapped them to v2 and kept the packet-derived text the v1 page showed.
- A malformed packet reports an error instead of throwing.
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
