# Using OmaPihole

Back to the [README](../README.md).

## Mouse and keys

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
| Tab, Shift+Tab | Move to the next or previous panel on the bar |
| Esc | Leave a text field, close settings, then close the panel |

The bottom of the panel lists the keys that work right now.

## The bar

While blocking is on, the bar shows the metric set by `barMetric`: the share blocked, the query rate, or the 24-hour total. While blocking is paused, it shows a live countdown instead, and returns to the metric at 0 without sitting on `0:00`.

Away from home (a private-IP Pi-hole that is unreachable), the bar shows just the muted mark and the panel says how old the last-known numbers are. See [Troubleshooting](troubleshooting.md) for what each state means.

## The panel

- **The 24-hour chart** shows all queries, faded, with the blocked ones on top in the accent colour. The key under it says which is which.
- **Pause blocking** pauses for 30 seconds, 5 minutes, 15 minutes or an hour. While paused, the panel counts down and offers **Resume**; while blocking is off, **Enable**.
- **The blocked list** shows **this computer's** recent blocks: the Pi-hole reports the address it sees this computer at, and the panel asks for that client's blocked queries. Behind a reverse proxy or NAT the Pi-hole sees the proxy instead; then the list falls back to the whole network, and its heading says so.
  - Click a domain to copy it.
  - **Allow** turns into **Confirm**; a second click within four seconds adds an exact allowlist entry with the comment “Allowed from OmaPihole”. Remove it from the Pi-hole's Domains page if you change your mind.
- **Updates and warnings.** When the Pi-hole is behind its latest release, a line names what to update; click it for the dashboard. A count of Pi-hole warnings opens its messages page.

## Keybindings

The widget answers IPC, so a key can open the panel, or pause without opening it. For example, in `~/.config/hypr/bindings.lua`:

```lua
o.bind("SUPER + ALT + H", "Pi-hole panel", "omarchy-shell shell toggle bvisagie.omapihole")
o.bind("SUPER + ALT + P", "Pause Pi-hole for 5 minutes", "omarchy-shell bvisagie.omapihole pause 300")
o.bind("SUPER + ALT + SHIFT + P", "Resume Pi-hole blocking", "omarchy-shell bvisagie.omapihole resume")
```

The panel opens on the focused monitor. `omarchy-shell bvisagie.omapihole open|close|toggle` do the same. `refresh` polls now, and `pause` takes 1–86400 seconds.
