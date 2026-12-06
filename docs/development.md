# Development

Back to the [README](../README.md).

## Tests and lint

```sh
python3 -m unittest discover -s tests -v   # helper, and the helper against the demo Pi-hole
node --test tests/test_*.js                # model, QML rules, catalog, manifest, docs links
uvx ruff check                             # lint
```

To check the plugin the way Omarchy will, validate a clean copy of a commit:

```sh
mkdir -p /tmp/omapihole && git archive HEAD | tar -x -C /tmp/omapihole && omarchy plugin validate /tmp/omapihole
```

After changing QML, copy it into `~/.config/omarchy/plugins/bvisagie.omapihole/` and run `omarchy restart shell`: a hot reload can keep the old code running.

## Strings and translations

The plugin's strings are in `i18n/en.json`, read through Omarchy's `Commons.Translations`. In QML, write `tr("key", "English")`; in `Model.js`, `say(loc, "key", "English")`. Then run `node tests/tools/build_catalog.js` to update the catalog, which a test checks. To translate, add `i18n/<code>.json` with any subset of the keys, using a code from Omarchy's `default/i18n/locales.json`.

## Omarchy versions

OmaPihole supports Omarchy 4.5 and 4.6.

- Call a bar or shell function outside the API both versions share only after checking it exists (`typeof root.bar.x === "function"`). Calling a missing function throws, and inside `close()` that once left the panel open with the keyboard held. `tests/test_qml.js` lists the shared API and fails an unguarded call outside it.
- Check any new shell API against the 4.5 source, for example:

  ```sh
  gh api 'repos/basecamp/omarchy/contents/shell/Ui/KeyboardPanel.qml?ref=v4.5.0' --jq .content | base64 -d
  ```

- The panel's body is `KeyboardPanel`'s lazy `content`, built on first open. Code at the panel's root reaches it only as `body`, which is null until then.

## The demo Pi-hole

`tests/tools/demo_pihole.py` is a stand-in Pi-hole that serves made-up data: a fixed 24-hour curve, three `example.*` domains, up-to-date versions and no warnings. It answers only on this computer and needs no password. `--update-available` and `--warnings N` show the update and warning lines.

```sh
python3 tests/tools/demo_pihole.py --localhost --port 8080   # http://pihole.localhost:8080
```

## Screenshots

`preview.png`, `assets/paused.webp` and `assets/settings.webp` are taken against the demo Pi-hole, so no real address or domain appears in them.

1. Back up your settings: `cp -a ~/.config/omarchy/shell.json /somewhere/safe/`.
2. Start the demo Pi-hole as above. Don't use `pi.hole`, which may resolve to your real one.
3. Point the widget at it, and clear anything personal, so the settings screenshot shows only defaults:

   ```sh
   omarchy bar set bvisagie.omapihole url 'http://pihole.localhost:8080'
   omarchy bar set bvisagie.omapihole dashboardUrl ''
   omarchy bar set bvisagie.omapihole caFile ''
   omarchy bar set bvisagie.omapihole allowInsecure false --json
   omarchy bar set bvisagie.omapihole passwordFile '~/.config/omapihole/password'
   omarchy bar set bvisagie.omapihole barMetric percent
   ```

4. On an empty workspace, capture with `grim`, and crop to 1536×1024 with the bar on top and the panel under the widget:
   - `preview.png`: the panel with blocking on;
   - `assets/paused.webp`: after `omarchy-shell bvisagie.omapihole pause 300`;
   - `assets/settings.webp`: the settings form (`s`).
5. Look at every image for anything that isn't the demo's: an address, a domain, a window or a notification.
6. Restore: delete the demo's session with `rm -f ~/.local/state/omapihole/session` *before* restoring `shell.json` (the shell watches it, and the widget logs in to your Pi-hole as soon as it changes), copy your `shell.json` back, and stop the demo. The widget logs in to your Pi-hole once.
