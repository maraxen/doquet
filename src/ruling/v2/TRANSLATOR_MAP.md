# v1 → doquet/2 translator map

| v1 path | v2 target | note |
| --- | --- | --- |
| schema_version | dropped | envelope marker; v2 uses schema doquet/2 |
| shell_mode | dropped | runtime vs static is a shell concern |
| packet_v | dropped | v2 schema replaces packet_v |
| packet_id | packet_id | carried so channels keep the same id |
| title | title | carried for the shell |
| created_at | created_at | carried for the channel packet |
| epistemic_mode | epistemic_mode | copied |
| read_only | read_only | carried for the channel packet |
| origin | origin | copied |
| origins | dropped | not shown in v1 |
| items | items | each item becomes an ItemV2 |
| sheet_only | sheet_only | carried so the offline-sheet heading can count ids |
| sheet_items | sheet_items | [{item_id, text}] from each sheet item's id and show.text; empty text becomes (figure) |
| total_open_count | dropped | not shown as packet-derived card text |
| remaining_count | dropped | not shown as packet-derived card text |
| answers | answers | carried so V2Shell seeds /ruling |
| revs | revs | carried so saves use the stored rev |
| waivers | Section of Text | packet waivers render on each triage card |
| show.text | Text | also data.item.title and data.item.text |
| show.context | Text | shown under the subject |
| show.surface | Text | used when facets.surface is absent |
| show.image_svg | Image | encoded as a data:image/svg+xml URL |
| show.image_png | Image | encoded as a data:image/png URL when no SVG |
| show.target_width_px | Image toolbar, or Text when there is no image | v1 ImageViewer shows Target Npx |
| show.run_id | Text | shown on approve items |
| show.output_path | Text | shown on approve items |
| show.sha256 | Text | shown on approve items |
| show.fresh | Text | shown as fresh or stale on approve items |
| show.rule | Text | shown on classify items |
| show.match | Text | shown on classify items |
| show.field | Text | shown on classify items |
| show.panel | Text | shown on classify items |
| show.idea_body | data.item.idea_body | not shown by v1; kept on data.item; producers that want it shown declare a Markdown node in v2 |
| triage_meta.workflow_status | Text | detail chip |
| triage_meta.source | Text | detail chip and source line |
| triage_meta.tag | Text | queue and detail chip |
| triage_meta.severity | Text | queue and detail chip |
| triage_meta.quote | Quote | details drawer |
| triage_meta.reason | Text | details drawer |
| triage_meta.suggestion | Suggestion | Reveal(isRuled) when suggestion_reveal is after_ruling |
| triage_meta.suggested_value | /agent/suggested | used by agreesWithSuggestion |
| triage_meta.suggestion_reveal | Reveal | after_ruling hides Suggestion until ruled |
| triage_meta.detector_rules | Tags | details drawer |
| triage_meta.prediction | dropped | not shown in v1 |
| triage_meta.disagreement | Text | queue chip |
| triage_meta.pattern_cluster | Text | label, shape, n, clear/mild, share |
| triage_meta.is_probe | Text | detail shows the word probe |
| triage_meta.relayed_candidates | Text, and ruling.candidates on conflict_choice | card text of ruling_id, verdicts, rewrite; conflict_choice also copies valid entries onto ruling.candidates when answer.candidates is absent, keeping the first of a repeated ruling_id |
| triage_meta.audit_trail | dropped | not shown in v1 |
| triage_meta.editor_ref | dropped | v1 shows an Open in Editor button, not the ref strings |
| triage_meta.feedback_kind | ruling.feedback_kind | copied onto ack when the answer omits it |
| triage_meta.waivers | Section of Text | merged with packet waivers |
| triage_meta.batch_action | dropped | not shown in v1 |
| triage_meta.cli_command | ruling.command | preview falls back to this command |
| triage_meta.run_id | Text | approve fallback when show.run_id is absent |
| triage_meta.output_path | Text | approve fallback |
| triage_meta.sha256 | Text | approve fallback |
| triage_meta.fresh | Text | approve fallback |
| triage_meta.rule | Text | classify fallback |
| triage_meta.match | Text | classify fallback |
| triage_meta.field | Text | classify fallback |
| triage_meta.panel | Text | classify fallback |
| triage_meta.source_freshness | Text | state, figure, path, digest prefix, failures, errors |
| triage_meta.needs_quote | ruling.needs_quote | copied onto ack when the answer omits it |
| triage_meta.flow_lock | ruling.flow_lock | copied onto approve when the answer omits it |
| triage_meta.batch_kind | ruling.batch_kind | copied onto ack when the answer omits it |
| answer.kind | ruling.kind | binary/classify → choice; conflict_choice → conflict; others keep the name |
| answer.labels | ruling.labels | kept on choice; choicesFor uses them for button text |
| answer.swipe | choices[].swipe | left/right raw values become swipe directions |
| answer.irreversible | ruling.irreversible | kept on the translated spec |
| answer.tags | ruling.tags | tags and conflict |
| answer.severities | ruling.severities | tags and conflict |
| answer.allow_rewrite | ruling.allow_rewrite | tags and conflict |
| answer.default_verdicts | ruling.default_verdicts | tags and conflict |
| answer.default_rewrite | ruling.default_rewrite | tags and conflict |
| answer.positive | ruling.positive | kept so binary saves stay {value} |
| answer.negative | ruling.negative | kept so binary saves stay {value} |
| answer.actions | ruling.actions | ack and approve |
| answer.feedback_kind | ruling.feedback_kind | ack |
| answer.batch_kind | ruling.batch_kind | ack |
| answer.needs_quote | ruling.needs_quote | ack |
| answer.flow_lock | ruling.flow_lock | ack |
| answer.require_note | ruling.note | true becomes required; the v1 flag is also kept |
| answer.candidates | ruling.candidates | approve keeps figure_id candidates; conflict_choice copies entries with a string ruling_id and object verdicts, dropping the rest and later repeats of a ruling_id |
| answer.allow_dismiss | ruling.allow_dismiss | approve |
| answer.options | ruling.options | kept so classify saves stay {classification}; omitted or empty v1 options write the same default list choicesFor uses |
| answer.command | ruling.command | preview |
| answer.read_only | ruling.read_only | preview; v1 PreviewAnswerSpec has no read_only field, so this maps only when a producer sets it |
| items.show.triage_meta | dropped | nested copy; translator reads item.triage_meta |
| blind show extra keys | dropped | keys outside the blind show set, including FORBIDDEN_SHOW_KEYS, are omitted so findBlindLeaks accepts the packet |
| blind triage_meta | dropped | blind packets refuse triage_meta; omitted rather than copied into /item or /agent |
| blind facets extra keys | dropped | only deck, surface, adapter, feature are copied |
| item.subject_key | dropped | blind identity key; not copied onto ItemV2 |
| item.client_id | item_id | blind items use client_id as item_id |
| item.item_id | item_id | triage items keep item_id; client_id wins when both exist |
| item.inputs_sha256 | inputs_sha256 | copied |
| item.facets | facets | copied; blind keeps only BlindFacets keys |
| item.adapter | Text | triage cards show the adapter; v1 queue and detail chips already render it |
| item.feature | dropped | not shown as card text in v1 |
| item.answer_status | dropped | used by queue filters; not shown as packet-derived card text |
| item.origin_label | dropped | not shown in v1 |
| item.origin | dropped | not shown in v1 |
| item.is_probe | Text | detail shows the word probe |
| waivers[].content_hash | dropped | v1 shows a 12-character prefix; the translator copies code, target, reason and command |
| answer.kind binary keys | choices[].key | v1 maps positive to y and negative to n |
| answer.kind classify keys | choices[].key | v1 has no per-choice keys for classify; key stays unset |
