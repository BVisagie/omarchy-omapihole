# Updating and removing

Back to the [README](../README.md).

## Update

```sh
omarchy plugin update bvisagie.omapihole
omarchy restart shell
```

The shell hot-reloads the widget after an update, but keeps the QML it compiled before, so the old code can keep running (or briefly show "Not configured"). `omarchy restart shell` loads the new version.

## Omarchy 4.0

This version needs Omarchy 4.5 or newer. On Omarchy 4.0, keep the last release that supports it:

```sh
git -C ~/.config/omarchy/plugins/bvisagie.omapihole checkout v0.2.0
omarchy restart shell
```

Don't run `omarchy plugin update` for this plugin while you stay on 4.0: it would move the checkout forward to the current version again. After upgrading Omarchy, return with `git -C ~/.config/omarchy/plugins/bvisagie.omapihole checkout main`, then update.

## Remove

```sh
omarchy plugin remove bvisagie.omapihole
rm -rf ~/.local/state/omapihole
```

`plugin remove` deletes the plugin checkout. The second line removes the saved session. Neither touches `~/.config/omapihole/password`.
