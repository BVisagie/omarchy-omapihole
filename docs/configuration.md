# Configuration

Open the panel and click the gear (or press `s`) to change the settings, or set them from a terminal with `omarchy bar set`. Back to the [README](../README.md).

## The API URL needs the port

The API URL is where OmaPihole sends every request, so it must include the port that serves Pi-hole's web interface and API, unless that is the default for the scheme (80 for `http`, 443 for `https`). Use the address your dashboard opens at, without `/admin/`:

```text
Dashboard: http://pi.hole:8080/admin/
API URL:   http://pi.hole:8080
```

For Pi-hole in Docker, use the host's published port: with a `8080:80` mapping, that is `:8080`.

## Dashboard URL

**Dashboard URL** only sets where the dashboard opens (the ↗ button, `o`, and right-click unless it is set to pause). It is not used for API requests and does not supply a missing port; leave it empty when the dashboard is at the API URL plus `/admin/`.

## HTTPS

**Prefer HTTPS.** `http://` sends the password and session ID without encryption, so use it only on a trusted LAN. For a Pi-hole with its own certificate, point **CA certificate file** (`caFile`) at the PEM file that signed it. **Allow insecure TLS** only skips certificate verification for `https://`: it has no effect on `http://` and cannot fix a wrong address or port.

## Passwords

The app password lives in its own file, mode 600, never in `shell.json`. Keep it outside `~/.config/omarchy/`, which is what people commit to dotfiles repos; the default is `~/.config/omapihole/password`. OmaPihole has no prompt for a 2FA code, so with 2FA on, use the Pi-hole's app password.

Passwordless Pi-holes work with an empty or missing password file.

## More than one Pi-hole

Give each Pi-hole its own password file, and switch **URL** and **Password file** together in settings rather than overwriting one file. A refresh that has to log in mid-switch then never pairs one Pi-hole's URL with another's password.

## Every setting

Settings are stored on the widget's `shell.json` layout entry. Booleans and integers need `--json` or they land as strings (the plugin still coerces hand-edited strings):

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
| `refreshSeconds` | `20` | Bar poll interval, 10–120 seconds. `0` turns timed polling off; see [Network and privacy](privacy.md#what-is-polled-and-when). |
| `barMetric` | `percent` | Bar label while blocking is on: `percent`, `rate` (queries per minute), or `queries` (24h total). Pause and off override it. |
| `rightClick` | `dashboard` | `dashboard` opens the dashboard; `pause` pauses for 5 minutes while blocking is on and resumes while it is paused or off. |
