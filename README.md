<p align="center">
  <img src="assets/icon.png" width="128" height="128" alt="OmaPihole mark: a shield with a switch set into it">
</p>

# OmaPihole

<p align="center">
  <img src="preview.png" alt="The OmaPihole panel open below the Omarchy bar: 34% blocked in the last 24 hours, a sparkline, query stats, pause buttons, and the domains blocked on this computer">
</p>

Pi-hole presence in the Omarchy bar: **state, pause, glance.**

Not a dashboard. A shield in the bar, a pause in the panel.

- See that blocking is on — or that you paused it for a broken site and forgot.
- Pause for 30 seconds, 5 minutes, 15 minutes, or an hour without leaving the current window, or from a keybinding.
- See what the Pi-hole just blocked **for this computer**. Click a domain to copy it, or allow it after a confirming second click.
- Glance at the last 24 hours’ block rate, and notice when the Pi-hole has an update or warnings waiting.

One Pi-hole. The app password lives in a mode-600 file, never in `shell.json`.

<p align="center">
  <img src="assets/paused.webp" width="49%" alt="Paused: the bar counts down 4:55 in the urgent color, and the panel says resumes in 4:55 with a Resume button">
  <img src="assets/settings.webp" width="49%" alt="Settings: the API URL http://pi.hole:8080, the password file, optional dashboard URL and CA certificate file, and Test connection">
</p>

## Requirements

- **Omarchy 4.5 or newer.** On Omarchy 4.0, stay on [`v0.2.0`](#omarchy-40).
- **Pi-hole v6.** Tested with Pi-hole Core 6.6, Web 6.6.1 and FTL 6.9.
- `python3`, `curl`, and `wl-copy` (for copying domains), all part of a standard Omarchy install.

## Install

OmaPihole is a third-party plugin and runs **unsandboxed** inside `omarchy-shell`, with your user permissions. Review the repository before enabling it.

```sh
omarchy plugin add https://github.com/BVisagie/omarchy-omapihole.git --enable
```

Without `--enable`, Omarchy clones the repo, validates the manifest, and leaves the widget off so you can read the checkout at `~/.config/omarchy/plugins/bvisagie.omapihole/` first. Enable it later with `omarchy plugin enable bvisagie.omapihole`. The widget lands in the right bar section.

## Setup

1. On the Pi-hole: **Settings → Web interface / API → app password**.
2. Pi-hole supports one application password. If another integration already uses it, reuse that password instead of needlessly rotating it.
3. Write the password to `~/.config/omapihole/password` (outside `~/.config/omarchy/`, which is what people commit to dotfiles repos) and `chmod 600` that file. OmaPihole does not support an interactive TOTP prompt; use the Pi-hole application password when 2FA is enabled.
4. Left-click the muted shield, fill in the API URL, and **Test connection** (or press Enter). A successful test saves; **Save** stores the settings without testing. If the test fails, its message names the cause, such as `Connection refused`.

### The API URL needs the port

The API URL is where OmaPihole sends every request, so it must include the port that serves Pi-hole's web interface and API, unless that is the default for the scheme (80 for `http`, 443 for `https`). Use the address your dashboard opens at, without `/admin/`:

```text
Dashboard: http://pi.hole:8080/admin/
API URL:   http://pi.hole:8080
```

For Pi-hole in Docker, use the host's published port: with a `8080:80` mapping, that is `:8080`.

**Dashboard URL** only sets where the dashboard opens (the ↗ button, `o`, and right-click unless it is set to pause). It is not used for API requests and does not supply a missing port; leave it empty when the dashboard is at the API URL plus `/admin/`.

**Prefer HTTPS.** `http://` sends the password and session ID without encryption, so use it only on a trusted LAN. For a Pi-hole with its own certificate, point **CA certificate file** (`caFile`) at the PEM file that signed it. **Allow insecure TLS** only skips certificate verification for `https://`: it has no effect on `http://` and cannot fix a wrong address or port.

To change settings later, open the panel and click the gear (or press `s`). Passwordless Pi-holes work with an empty or missing password file.

If you use more than one Pi-hole, give each its own password file, and switch **URL** and **Password file** together in setup rather than overwriting one file. A refresh that has to log in mid-switch then never pairs one Pi-hole's URL with another's password.

## Using it

| | |
|---|---|
| Left click | Open / close the panel |
| Middle click | Refresh now |
| Right click | Open the dashboard; with `rightClick` set to `pause`, pause for 5 minutes, or resume |
| `1` `2` `3` `4` | Pause 30s / 5m / 15m / 1h |
| `e` | Resume / enable while paused or off |
| `r` | Refresh |
| `o` | Open dashboard |
| `s` | Settings |
| Esc | Leave a text field, close settings, then close the panel |

While blocking is paused, the bar shows a live countdown instead of the metric, and returns to it at 0 without sitting on `0:00`. Away from home (a private-IP Pi-hole that is unreachable), the bar shows just the muted mark and the panel says how old the last-known numbers are.

The blocked list shows **this computer's** recent blocks: the Pi-hole reports the address it sees this computer at, and the panel asks for that client's blocked queries. Behind a reverse proxy or NAT the Pi-hole sees the proxy instead; then the list falls back to the whole network, and its heading says so. Click a domain to copy it. **Allow** turns into **Confirm**; a second click within four seconds adds an exact allowlist entry with the comment “Allowed from OmaPihole”. Remove it from the Pi-hole’s Domains page if you change your mind.

When the Pi-hole is behind its latest release, a line names what to update; click it for the dashboard. A count of Pi-hole warnings opens its messages page.

### Keybindings

The widget answers IPC, so a key can open the panel, or pause without opening it. For example, in `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + H", "Pi-hole panel", "omarchy-shell shell toggle bvisagie.omapihole")
o.bind("SUPER + ALT + P", "Pause Pi-hole for 5 minutes", "omarchy-shell bvisagie.omapihole pause 300")
o.bind("SUPER + ALT + SHIFT + P", "Resume Pi-hole blocking", "omarchy-shell bvisagie.omapihole resume")
```

The panel opens on the focused monitor. `omarchy-shell bvisagie.omapihole open|close|toggle` do the same. `refresh` polls now, and `pause` takes 1–86400 seconds.

## Settings

Stored on the widget’s `shell.json` layout entry. Booleans and integers need `--json` or they land as strings (the plugin still coerces hand-edited strings):

```sh
omarchy bar set bvisagie.omapihole url 'https://pi.hole'
omarchy bar set bvisagie.omapihole caFile '~/.config/omapihole/pihole-ca.crt'
omarchy bar set bvisagie.omapihole refreshSeconds 30 --json
```

| Key | Default | Meaning |
|---|---|---|
| `url` | `""` | API URL, with the port unless it is 80 for `http` or 443 for `https`: e.g. `http://pi.hole:8080`. A trailing `/admin` or `/api` is dropped; any other path is kept for a reverse proxy. Empty means unconfigured. |
| `dashboardUrl` | `""` | Where the dashboard opens, when the web interface is not at `url` + `/admin/`. Not used for API requests. |
| `passwordFile` | `~/.config/omapihole/password` | App password file. Must be mode 600 if it exists. |
| `allowInsecure` | `false` | Skip certificate verification for `https://`. No effect on `http://`. Prefer `caFile`. |
| `caFile` | `""` | PEM file that signed the Pi-hole's HTTPS certificate, passed to curl as `--cacert`. Empty uses the system trust store. |
| `refreshSeconds` | `20` | Bar poll interval, 10–120 seconds. `0` turns timed polling off; see [Network and privacy](#network-and-privacy). |
| `barMetric` | `percent` | Bar label while blocking is on: `percent`, `rate` (queries per minute), or `queries` (24h total). Pause and off override it. |
| `rightClick` | `dashboard` | `dashboard` opens the dashboard; `pause` pauses for 5 minutes while blocking is on and resumes while it is paused or off. |

## Network and privacy

OmaPihole talks only to the Pi-hole you configure, through the system's `curl`, limited to HTTP and HTTPS. Nothing in your setup configures it: `curl` reads no `~/.curlrc`, gets none of your shell's environment (so no proxy, CA or key-log variables), follows no redirects, and takes the URL literally. The helper runs in isolated system Python. A URL with a user name or password in it is refused, since URLs appear on `curl`'s command line. A bar refresh gives up after 12 seconds and anything else after 20, and the widget stops a helper that runs on past that, together with its `curl`.

- **Every `refreshSeconds`** (20 by default): blocking state and the 24-hour summary. Set `refreshSeconds` to `0` to stop timed polling; the widget then asks only at start-up, when the panel opens, when you refresh, pause or allow, and once when a pause you set runs out, to confirm blocking is back.
- **While the panel is open**, once a minute: the 24-hour history, this computer's address as the Pi-hole sees it and its recent blocked queries (or the network's, as a fallback), the Pi-hole's version information, and its warning count. The Pi-hole itself checks GitHub for new versions; OmaPihole never contacts anything else.
- **On a 429** (rate limit), timed polls back off for 60, 120, then 300 seconds.

What it keeps on disk: the Pi-hole session ID, with the host and the TLS settings (**Allow insecure TLS**, **CA certificate file**) it was made with, in `~/.local/state/omapihole/session` (mode 600). The `omapihole` state folder must be your own and writable only by you, or the helper refuses it; a session file anyone else could write is deleted unused. A session saved for one Pi-hole is never sent to another. After a change to the URL or the TLS settings, the old session is logged out with the settings it was made with, and a new one starts. **Test connection** uses a throwaway session that it logs out of afterwards. Only the helper reads the password, and it sends it only to the Pi-hole, to log in. The password and the session ID reach `curl` on its standard input and a pipe, never on its command line, where other local users could read them.

The setup form reads the clipboard only when you paste into it with Ctrl+V or Shift+Insert, and then through the helper's `wl-paste`. The helper accepts at most 4 KB of text read within 2 seconds, or nothing. No mouse button pastes into those fields, and the right-click menu is off. Each field holds at most 4096 characters, and a paste can't be undone with Ctrl+Z: the field forgets its undo history after a paste, when you leave it, and every 100 edits, so it can't grow without limit. **Test connection** saves only the settings it tested; if you change one while it runs, it asks you to test again.

Copying a blocked domain hands it to `wl-copy` on its standard input, and **Allow** passes it to the helper in its environment, so neither appears on a command line other local users can read. **Allow** asks for a second click, and that click counts only for the Pi-hole and settings the domain was listed under; while it waits, the full domain is shown.

## Update

```sh
omarchy plugin update bvisagie.omapihole
omarchy restart shell
```

The shell hot-reloads the widget after an update, but keeps the QML it compiled before, so the old code can keep running (or briefly show "Not configured"). `omarchy restart shell` loads the new version.

### Omarchy 4.0

This version needs Omarchy 4.5. On Omarchy 4.0, keep the last release that supports it:

```sh
git -C ~/.config/omarchy/plugins/bvisagie.omapihole checkout v0.2.0
omarchy restart shell
```

Don't run `omarchy plugin update` for this plugin while you stay on 4.0: it would move the checkout forward to the current version again. After upgrading Omarchy, return with `git -C ~/.config/omarchy/plugins/bvisagie.omapihole checkout main`, then update.

## Troubleshooting

Start with the address, the port and the network; turn to the password when the bar says `auth`. **Test connection** in settings shows the reason, and so does the panel, except in Away from home.

- **Away from home.** The API URL is a private IP address (`10.x`, `172.16–31.x`, `192.168.x`) and the Pi-hole did not answer: a timeout, a refused connection, or a TLS failure. It does not prove you are away. **Test connection** shows which of these it was. Check that the URL has the right port (see [The API URL needs the port](#the-api-url-needs-the-port)), that the Pi-hole is running, and that this computer can reach it, for example over a VPN.
- **Offline.** The same, for a URL that uses a hostname such as `pi.hole`.
- **Failed.** The request did not get a usable answer, or could not start; the panel shows the reason. A common cause is another web server on that port, so check the port first. Others are a missing `caFile`, a server error from the Pi-hole, or its blocking status reported as failed.
- **`auth` in the bar, Auth failed in the panel.** The password could not be used: the password file is missing, unreadable or not mode 600, or the Pi-hole rejected it, for example the web password of a Pi-hole with 2FA. Use the app password; see [Setup](#setup).
- **`Pi-hole is rate-limiting`.** Too many logins, or no free API sessions (`webserver.api.max_sessions`). OmaPihole backs off on its own; a manual refresh retries at once.
- **TLS verification failed.** Set `caFile` to the certificate authority that signed the Pi-hole's certificate. Pi-hole renews its own self-signed certificate with a new CA, so after a renewal, export it again.
- **The blocked list says “on the network”.** The Pi-hole sees this computer through a proxy or NAT, so it cannot tell this computer's queries apart.

## Uninstall

```sh
omarchy plugin remove bvisagie.omapihole
rm -rf ~/.local/state/omapihole
```

`plugin remove` deletes the plugin checkout. The second line removes the saved session. Neither touches `~/.config/omapihole/password`.

## Development

```sh
python3 -m unittest discover -s tests -v   # helper
node --test tests/test_*.js                # model, QML rules, catalog, manifest
uvx ruff check                             # lint
```

To check the plugin the way Omarchy will, validate a clean copy of a commit:

```sh
mkdir -p /tmp/omapihole && git archive HEAD | tar -x -C /tmp/omapihole && omarchy plugin validate /tmp/omapihole
```

The plugin's strings are in `i18n/en.json`, read through Omarchy's `Commons.Translations`. In code, write `tr("key", "English")`, then run `node tests/tools/build_catalog.js` to update the catalog. To translate, add `i18n/<code>.json` with any subset of the keys, using a code from Omarchy's `default/i18n/locales.json`.

See [CHANGELOG.md](CHANGELOG.md) for what changed, and [SECURITY.md](SECURITY.md) to report a vulnerability.

## License

[MIT](LICENSE)
