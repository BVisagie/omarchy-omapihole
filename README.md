<p align="center">
  <img src="assets/icon.png" width="128" height="128" alt="OmaPihole mark: a shield with a switch set into it">
</p>

# OmaPihole

<p align="center">
  <img src="preview.png" alt="The OmaPihole panel open below the Omarchy bar: 33.8% blocked in the last 24 hours, a chart of queries and blocked queries with its key, query stats, four pause buttons under a pause blocking heading, the domains blocked on this computer, and the keys that work">
</p>

Pi-hole presence in the Omarchy bar: **state, pause, glance.**

Not a dashboard. A shield in the bar, a pause in the panel.

- See that blocking is on — or that you paused it for a broken site and forgot.
- Pause for 30 seconds, 5 minutes, 15 minutes, or an hour without leaving the current window, or from a keybinding.
- See what the Pi-hole just blocked **for this computer**. Click a domain to copy it, or allow it after a confirming second click.
- Glance at the last 24 hours’ block rate, and notice when the Pi-hole has an update or warnings waiting.

One Pi-hole. The app password lives in a mode-600 file, never in `shell.json`.

<p align="center">
  <img src="assets/paused.webp" width="49%" alt="Paused: the bar counts down 4:51 in the urgent color, and the panel says resumes in 4:51 with a Resume button, and lists e resume among its keys">
  <img src="assets/settings.webp" width="49%" alt="Settings: the API URL http://pihole.localhost:8080, the password file, optional dashboard URL and CA certificate file, Allow insecure TLS, and Test connection">
</p>

## Requirements

- **Omarchy 4.5 or newer.** On Omarchy 4.0, stay on [`v0.2.0`](docs/updating.md#omarchy-40).
- **Pi-hole v6.** Tested with Pi-hole Core 6.6, Web 6.6.1 and FTL 6.9.
- `python3`, `curl`, and `wl-copy` (for copying domains), all part of a standard Omarchy install.

## Install

OmaPihole is a third-party plugin and runs **unsandboxed** inside `omarchy-shell`, with your user permissions. Review the repository before enabling it.

```sh
omarchy plugin add https://github.com/BVisagie/omarchy-omapihole.git --enable
```

Without `--enable`, Omarchy clones the repo and leaves the widget off, so you can read the checkout at `~/.config/omarchy/plugins/bvisagie.omapihole/` first. Enable it later with `omarchy plugin enable bvisagie.omapihole`. The widget lands in the right bar section.

## Quick start

1. On the Pi-hole: **Settings → Web interface / API → app password**. A Pi-hole has one app password: if another integration already uses it, reuse it.
2. Save it in `~/.config/omapihole/password` and `chmod 600` that file. Keep it out of `~/.config/omarchy/` and any dotfiles repo.
3. Left-click the muted shield, enter the API URL **with its port**: the address the dashboard opens at, without `/admin/`, such as `http://pi.hole:8080`.
4. Press **Test connection** (or Enter). A successful test saves, and **Save** stores the settings without testing. If the test fails, its message names the cause, such as `Connection refused`.

The gear in the panel, or `s`, opens the settings again. [Configuration](docs/configuration.md) covers the port, HTTPS, more than one Pi-hole and every setting.

## Using it

Left-click the shield for the panel, middle-click to refresh, right-click for the dashboard. The panel lists its keyboard shortcuts at the bottom, and a key can open it or pause blocking from anywhere: see [Usage](docs/usage.md).

## Documentation

- [Configuration](docs/configuration.md): the API URL and port, HTTPS, passwords, and every setting.
- [Usage](docs/usage.md): the bar, the panel, keys and keybindings.
- [Network and privacy](docs/privacy.md): what is sent, when, and what is kept on disk.
- [Troubleshooting](docs/troubleshooting.md): Away from home, Offline, Failed and `auth`.
- [Updating and removing](docs/updating.md), including staying on Omarchy 4.0.
- [Development](docs/development.md): tests, translations, Omarchy versions and screenshots.
- [Changelog](CHANGELOG.md) and [Security](SECURITY.md).

## License

[MIT](LICENSE)
