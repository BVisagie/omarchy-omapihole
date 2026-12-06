# Changelog

All notable changes to OmaPihole. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2026-12-06

### Fixed

- On Omarchy 4.6 the panel could not be closed: Esc, a click outside and the hotkey did nothing, and the open panel kept the keyboard, so only the compositor's own shortcuts still worked. It called a bar function 4.6 removed before hiding itself. It now hides first, and calls that function only where it exists.

### Changed

- The README is a short front page; the details are in `docs/` (configuration, usage, privacy, troubleshooting, updating and development).
- The screenshots are taken against a stand-in Pi-hole committed as `tests/tools/demo_pihole.py`, which serves made-up data.
- `omarchy-shell bvisagie.omapihole open`, `close` and `toggle` open the panel on the focused monitor, through the shell, as `omarchy-shell shell toggle bvisagie.omapihole` does.
- The panel's body is built the first time it opens, not on every monitor when the shell starts.

### Added

- A heading over the pause buttons, which now share the row's width, a key for the 24-hour chart, and a line listing the keys that work right now.

## [0.3.0] - 2026-12-05

### Changed

- **Requires Omarchy 4.5 or newer.** On Omarchy 4.0, stay on `v0.2.0` (see [Updating](docs/updating.md#omarchy-40)).
- The blocked list shows what the Pi-hole blocked for this computer, and falls back to the whole network, saying so, when the Pi-hole sees this computer through a proxy or NAT.
- The palette is read as `Commons.Color`, every string is drawn as plain text, and animations follow `omarchy toggle animations`, as Omarchy's plugin guide asks.
- Settings are saved in one write that keeps the fields the setup form does not edit.
- The plugin's strings are in `i18n/en.json` and follow Setup > Language; numbers use the language's separator and digits. English only so far.
- The README explains that the API URL needs the port, what Dashboard URL and Allow insecure TLS do and don't do, and how to read Away from home, Offline, Failed and auth. Its screenshots are now real, taken against a demo Pi-hole.

### Added

- A line in the panel when the Pi-hole has an update waiting, and a count of its warnings.
- `caFile`: trust the certificate authority that signed the Pi-hole's HTTPS certificate, instead of skipping verification with `allowInsecure`.
- `rightClick`: `pause` makes a right click pause for five minutes, or resume.
- `refreshSeconds: 0` turns timed polling off.
- Timed polls back off while the Pi-hole is rate-limiting.

### Fixed

- The bar mark looked blurry and blocky on fractional display scales; it is now drawn with Qt's curve renderer and stays crisp.
- After a URL change, or when **Test connection** checked a draft URL, the saved session ID was sent to the other host. Sessions are now tied to their host, and **Test connection** uses a throwaway session.
- After a URL change, the old Pi-hole's session was logged out with the new Pi-hole's TLS settings, so turning on **Allow insecure TLS** for the new one sent the old session ID without a certificate check. Sessions now record the TLS settings they were made with, are logged out with those, and are not reused after the TLS settings change. A session saved before this change is dropped without a request, and OmaPihole logs in once more.
- A valid saved session let **Test connection** pass with a wrong password file.
- The same blocked domain could be listed more than once.
- A pause, resume or allow that waited behind another request used the settings saved by the time it ran, so saving another host meanwhile sent it to that host. It now goes to the host it was asked for.
- After a change of Pi-hole or TLS settings, the widget kept showing the previous connection's blocking state and numbers under the new one, and a late answer made with the old settings could still land. It now shows "Connecting…" until the new settings answer, and drops anything made under other settings.
- **Test connection** saved the form as it was when the test ended, so a change made during the test (such as turning on **Allow insecure TLS**) was saved untested. It now saves exactly what it tested, or asks you to test again.
- A response that was not valid UTF-8, deeply nested JSON, or a failed session write made the helper crash, and the widget showed "malformed helper output". These are now ordinary failures with a reason.
- Waiting pauses, resumes and allows had no limit. At most 8 wait, for at most 60 seconds, and one refused or dropped shows a notice.
- If the helper failed to start, waiting actions and **Test connection** could get stuck. An action arriving just as a run ended could also start a second run or lose the first run's result. The queue now advances after a failed start and keeps its order between runs.

### Security

- A pause, resume or allow that waited in the queue never reads or sends the password.
- `curl` is limited to HTTP and HTTPS and to 1 MB per response, and a URL with any other scheme is refused.
- The helper no longer inherits your settings. `curl` runs from the system folders with `-q` (no `~/.curlrc`), an environment of its own (no proxy, CA bundle or TLS key-log variables), `--max-redirs 0`, `--noproxy '*'`, `--globoff` and `--url`, so nothing you configured for `curl` can follow a redirect with the session ID, weaken certificate checks or multiply requests. A transfer `curl` reports as failed is a failure even if it got a status. The helper runs as `/usr/bin/python3 -I`, and `wl-paste` gets only what reaching the compositor takes.
- A run has a deadline: 12 seconds for a bar refresh, 20 otherwise, including the wait for the session lock. A transport failure skips the panel extras still to come. The widget stops a helper still running 5 seconds later, and `curl` and `wl-paste` die with it.
- The state folder must be a real folder of yours that only you can write; the lock and session file are reached through it, and never through a symlink. A session file others could write, or one naming an unsafe address, is deleted unsent. The password and session files are opened so that a FIFO can't stall the helper.
- URLs with a user name or password are refused, and the dashboard opens only for a plain `http(s)` URL.
- A copied domain goes to `wl-copy` on its standard input, and **Allow** passes the domain to the helper in its environment, not on a command line other local users can read.
- **Allow**'s second click counts only under the settings the first was made under, and the domain is shown in full while it waits.
- The setup fields hold at most 4096 characters, and empty their undo history after a paste, on focus loss and every 100 edits (never while an input method is composing), so repeated pastes can't grow the shell's memory.
- Blocked domains, history and error text from the Pi-hole are validated and bounded before they reach the panel.
- The setup fields never read the clipboard until you paste. Before Qt 6.12.1, a writable Qt text field reads every new clipboard offer, even one never pasted; the fields are now built on a text area, which does not, and stay read-only unless the setup form is showing.
- A paste into a setup field accepts at most 4 KB of clipboard text read within 2 seconds, or nothing, so a clipboard owner that sends without end or stalls can no longer hang the shell. Ctrl+V and Shift+Insert hand the read to the helper's `wl-paste`, which reads at most one byte past that limit. No mouse button pastes, and the text context menu is off: both would read inside the shell. Qt pastes the primary selection on a middle release even after a left drag out of the field, so the fields now handle every mouse button themselves. A mouse selection in them no longer becomes the primary selection, and a click while composing with an input method commits the text first.

## [0.2.0] - 2026-10-06

### Added

- **Allow** for a blocked domain, behind a confirming second click.
- Away-from-home state for a private-IP Pi-hole that is unreachable.

### Changed

- Setup and keyboard handling reworked; the panel opens with no pause chip selected.
- A 429 is a retryable failure, not a reason to show setup.

### Fixed

- Test connection checks the same endpoints the widget uses.
- The panel could stay open when the bar API was read-only.
- Popup text colors on a transparent bar, and muted text that was too faint to read.
- Responses from a previous URL could repaint the widget.

### Security

- The session ID is passed to `curl` on a pipe, not on its command line.
- Password and session files are read through one file descriptor.

## [0.1.0] - 2026-09-03

First release: blocking state, block rate and a pause countdown in the bar; a panel with the 24-hour sparkline, stats, pause chips and the last blocked domains; IPC for keybindings.

[0.4.0]: https://github.com/BVisagie/omarchy-omapihole/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/BVisagie/omarchy-omapihole/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/BVisagie/omarchy-omapihole/releases/tag/v0.2.0
[0.1.0]: https://github.com/BVisagie/omarchy-omapihole/commit/d083426
