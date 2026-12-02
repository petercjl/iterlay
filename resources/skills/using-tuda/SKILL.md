---
name: using-tuda
description: Install, check or update Tuda desktop when the user asks to manage the app. For Tuda image and video creation, editing, boards and assets, use only when explicitly invoked.
metadata:
  version: "0.1.5"
---

# Using Tuda

Use this skill for requests to install, check or update Tuda desktop. For canvas and creative operations, use it when the user invokes `/using-tuda`, `$using-tuda`, or explicitly asks to use it. Invocation does not authorize unrelated operations or additional paid generations.


Use the target-owned CLI when `.runtime/dist/main.js` is present: resolve the Skill directory from the host and run `node <Skill directory>/.runtime/dist/main.js`. Otherwise use the installed `tuda` command. The CLI requires Node.js 22.12+. Canvas operations also require Tuda desktop. Use the same entry for every command below.

Use the `tuda` CLI through your shell tool. App configuration and credentials are reused automatically; never read settings files, decrypt credentials, or configure a second model connection.

## Input, method and output

Input is the user’s requested board, assets and operation. Discover the exact live CLI schema, inspect the target, execute the authorized operation, then verify the persisted board and artifact. Output includes board/node IDs, task IDs for generation, managed/exported paths and remaining limitations. Model calls require the user’s requested generation; local board operations do not require model credentials.

Read [capabilities.json](capabilities.json) and [the generic adapter](adapters/generic.json) to resolve command execution when entering a new host. A missing terminal, Node runtime or desktop returns a capability error with the missing prerequisite.

## Manage Tuda desktop

- Run `tuda desktop check --json` before workspace commands for desktop requests. It returns the installed path and version, the stable release for this system, and whether an update is available. Desktop maintenance supports Apple silicon Mac and Windows x64.
- For an authorized first install run `tuda desktop install --json`. For an authorized upgrade run `tuda desktop update --json`. Carry through `--app-path` when the user selects a custom installation. If Tuda is running, have the user save and quit normally, then retry. If the command was interrupted, check the installed version before resuming.
- Report the verified installed version and path. For an existing current installation, report the no-op. The desktop commands work without opening Tuda or accessing its workspace. `tuda update` manages the CLI and Skill package.

## Start canvas work

1. Run `tuda status --json` and `tuda providers list --json`. If the command is missing, open Tuda → Settings → Coding Agent and repair the CLI installation. For an existing terminal whose PATH is stale, use the absolute launcher path shown there or open a new terminal.
2. Check the returned `ok` field and process exit code. Provider metadata reports saved configuration, not a guarantee that its remote service is available. If no usable image provider exists, guide the user to App model settings.
3. Run `tuda tools list --json` for the exact operation schemas. All workspace operations are accessible through `tuda call <operation> --input '<JSON>' --json`. Read [references/cli.md](references/cli.md) for examples.

## Conversation diagnostics

For an explicitly requested Agent diagnostic, use the shared creative-assistant `debug chats` and actual request `debug network` commands documented in [references/cli.md](references/cli.md). Read existing conversations before sending; preserve paid-media and confirmation boundaries.

## Create and edit

- A user request to generate authorizes that generation. Use one output unless variants were requested. Do not generate images merely to test a connection.
- Use `tuda image generate --prompt "…" --out ./result.png --json`. Omit `--provider` to use the App default; use IDs from provider discovery for an explicit selection. `tuda models list --provider <id> --json` lists the saved models.
- Pass local references as repeated `--reference <file>` options. The CLI imports them as managed assets. Edit with `tuda image edit --input <file> --prompt "…" --out <new-file> --json`; preserve the original.
- Use explicit `--board <id>` for an existing board named by the user. Inspect its contents first. Without --board, image and video commands use the default board configured in Settings → Coding Agent. When unset, they reuse or create CLI 创作. A deleted default board must be reselected before generating.
- Normal image and video commands wait for completion. `--async` returns task acceptance only; follow with `tuda tasks wait <id> --json` (add `--kind video` for videos). Ctrl+C or timeout ends waiting, not the provider task.
- Never blindly resubmit an operation after a lost response. Use a stable `--request-id` for image generation and query it as a task ID. Report interrupted or uncertain remote state instead of creating another paid task.
- When generation succeeds but export fails, reuse `tasks wait <id> --out …`; do not regenerate. Existing export files are protected unless the user explicitly requests replacement with `--overwrite`.

## Slice contact sheets and sprite grids

Use Tuda's local `image slice` / `slice_image` operation for cutting existing images; do not write Python, Pillow, ImageMagick or other agent-side cropping scripts. This operation reuses the App slicer without a model call, preserves the original, saves managed PNGs and adds the results to the target board.

- Inspect the source and confirm its actual row/column layout. For the 12-avatar example (3 rows × 4 columns): `tuda image slice --path <managed-path> --board <id> --rows 3 --columns 4 --out ./avatars --json`.
- Use `--node <id>` for an existing board image, or `--input <local-file>` to import and slice a local source. Supply exactly one source option. Omit `--board` to use the configured CLI default board.
- `--margin` trims the outside edges and `--gap` excludes equal gutters, measured in source pixels. Rows and columns are each limited to 1–8. Results follow reading order; odd dimensions can produce cells differing by one pixel.
- For uneven layouts or a single crop, pass `--crops '[{"x":10,"y":20,"width":300,"height":300}]'` instead of grid flags. Coordinates are original-image pixels; at most 64 regions. Review boundaries for clipped subjects before cutting.
- Slicing does not resize pixels, remove backgrounds or detect subjects automatically. Do not claim uniform dimensions or transparency unless verified. If requested cuts cannot preserve the subjects, adjust regions with the user instead of generating replacements.
- Return the managed paths/node IDs and optional exportedPaths. Export failure leaves slices on the board; recover with `assets export`, without slicing again. For ZIP delivery call `export_assets` with only the returned slice paths.

## Boards, video and assets

Ordinary reads, imports, edits, exports and verification run silently. Keep the current board and viewport unchanged; verify via returned data and files. Open or focus Tuda only when the user explicitly requests viewing it. Native MCP view tools require `userRequestedView: true` for that explicit request; completing work or reconnecting is not a viewing request.

- `tuda boards list|show|create|open`, `tuda assets list|import|export`, and `tuda video generate` cover common paths. See CLI help for arguments.
- Use the exact `tools list` schemas through `tuda call` for move, resize, arrange, duplicate, version selection, recoverable trash/restore, video remix/extend and stopping video polling. These operations retain the App's validation rules.
- Import files with `tuda assets import --input <file> --board <id> --json`. Advanced operations require returned managed paths; never substitute arbitrary filesystem paths.
- Video completion requires a managed local output path. Provider URLs are temporary and are not deliverables. Stopping local polling does not cancel a remote job or its billing.
- Export only requested results. Return task ID, board ID, managed and exported paths, warnings and validation limits; never expose tokens or provider credentials.

## Video and narration configuration

When the user asks to configure models, use `providers list --kind video|audio`, `providers show <id>` and `models list --provider <id>` for discovery. Use `providers set --kind video|audio --provider <id>` for incremental changes, `models set --kind video|audio --provider <id> --model <id>` for the saved default model, and `providers default <id> --kind video|audio` for the default service. These commands save configuration without generating media. Read [references/cli.md](references/cli.md) for examples.

Audio is an independent OpenAI-compatible TTS configuration with model, voice, base URL and speech endpoint; this version does not generate speech or support music/sound-effect models. Reuse existing credentials by omitting key flags. For new credentials use `--api-key-env <name>` or `--api-key-stdin`; never include raw keys in command arguments, chat, or `call --input`. Do not read settings files or decrypt credentials. Saving or listing a model does not prove remote availability.

## Saved annotation and mask requests

- Use `tuda call list_modification_requests --json` and `get_modification_request` to read a user's saved edit brief. Inspect its fixed source version and export the annotation/mask with `tuda assets export --path <managed-path> --out <local-file>` for visual inspection. Never substitute the currently active canvas version.
- A needs-input request must be clarified with the user before `clarify_modification_request`. Saving or clarifying does not call a model.
- Atomically `claim_modification_request` using a unique agent-session owner. The claim token is returned only by this call. Do not print or share it. Lists and detail views intentionally omit it.
- Execute `edit_image` with boardId, the request's sourcePath, reviewed prompt, modificationRequestId and claimToken. The App validates the claim, carries mask/reference inputs and binds one durable execution key. Do not use the convenience `image edit --input` for this path: it would re-import the fixed source.
- Wait for the returned task. Pass its actual succeeded `job.id` and managed output paths to `finish_modification_request` with the same requestId and claimToken. Completion appends results once to the original node and notifies its real board. Record errors with the same finish operation; do not fabricate results or auto-retry an unknown paid outcome.
- `tuda tasks cancel <id>` cancels a task only before provider submission. A running reply explicitly means remote cancellation and billing were not stopped. Ctrl+C stops waiting only. Unknown is not success: inspect history and provider state before submitting again.

## Optional command review metadata

`tuda guard descriptor` reads the bundled HOL Guard contribution source offline. It does not install Guard, enable protection, or grant permissions. Generation, editing, output writes, configuration installation and generic operation calls have different effects. Do not classify every `tuda call` or `tasks wait --out` as read-only. Guard's global policy remains authoritative; a descriptor does not isolate provider budgets or replace the user's authorization.

## Validate delivery

Generation success is distinct from delivery acceptance. For exact sizes, batches and editing work, read [references/visual-qa.md](references/visual-qa.md). Check actual file dimensions, original-resolution content and corresponding board metadata; a requested size is not proof of output size. `resize_image` affects canvas display width, not physical pixels. Layout checks find node overlaps, not clipped content. Use the bundled validation script when needed.

When a paid output fails validation, retain the task and board context, report the concrete failure and ask before an additional generation unless the user already authorized it. Do not require another permission for read-only inspection or the work already requested.
