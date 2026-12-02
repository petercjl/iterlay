# Tuda desktop distribution

This package distributes verified Windows and macOS installer manifests and immutable payloads. Tuda selects its operating system and CPU architecture when checking and applying desktop updates. Plugin, CLI and Skill releases use the independent `@lumyne/tuda-cli` package. Installation of this metadata package does not install or launch the desktop.

### Registry migration

Prepare a desktop migration release that reads `@lumyne/tuda`. Publish and verify that version under `@lumyne/tuda` first. Publish the same desktop version through `@petercjl/tuda-desktop` with payload URLs under the old package so installed desktop versions can reach it. Subsequent desktop releases use `@lumyne/tuda`. Existing clients that have yet to migrate can still obtain the migration release through the old package.

The CLI and Skill ship separately as `@lumyne/tuda-cli`. Users of the previous CLI can ask their current Agent to install the new package and update the existing `using-tuda` Skill.
