# Network and privacy

What OmaPihole sends, where, and what it keeps. Back to the [README](../README.md). To report a vulnerability, see [SECURITY.md](../SECURITY.md).

## How it connects

OmaPihole talks only to the Pi-hole you configure, through the system's `curl`, limited to HTTP and HTTPS. Nothing in your setup configures it: `curl` reads no `~/.curlrc`, gets none of your shell's environment (so no proxy, CA or key-log variables), follows no redirects, and takes the URL literally. The helper runs in isolated system Python. A URL with a user name or password in it is refused, since URLs appear on `curl`'s command line. A bar refresh gives up after 12 seconds and anything else after 20, and the widget stops a helper that runs on past that, together with its `curl`.

## What is polled and when

- **Every `refreshSeconds`** (20 by default): blocking state and the 24-hour summary. Set `refreshSeconds` to `0` to stop timed polling; the widget then asks only at start-up, when the panel opens, when you refresh, pause or allow, and once when a pause you set runs out, to confirm blocking is back.
- **While the panel is open**, once a minute: the 24-hour history, this computer's address as the Pi-hole sees it and its recent blocked queries (or the network's, as a fallback), the Pi-hole's version information, and its warning count. The Pi-hole itself checks GitHub for new versions; OmaPihole never contacts anything else.
- **On a 429** (rate limit), timed polls back off for 60, 120, then 300 seconds.

## What it keeps on disk

The Pi-hole session ID, with the host and the TLS settings (**Allow insecure TLS**, **CA certificate file**) it was made with, in `~/.local/state/omapihole/session` (mode 600). The `omapihole` state folder must be your own and writable only by you, or the helper refuses it; a session file anyone else could write is deleted unused.

## Sessions and the password

A session saved for one Pi-hole is never sent to another. After a change to the URL or the TLS settings, the old session is logged out with the settings it was made with, and a new one starts. **Test connection** uses a throwaway session that it logs out of afterwards.

Only the helper reads the password, and it sends it only to the Pi-hole, to log in. The password and the session ID reach `curl` on its standard input and a pipe, never on its command line, where other local users could read them.

## The clipboard and the setup form

The setup form reads the clipboard only when you paste into it with Ctrl+V or Shift+Insert, and then through the helper's `wl-paste`. The helper accepts at most 4 KB of text read within 2 seconds, or nothing. No mouse button pastes into those fields, and the right-click menu is off.

Each field holds at most 4096 characters, and a paste can't be undone with Ctrl+Z: the field forgets its undo history after a paste, when you leave it, and every 100 edits, so it can't grow without limit. **Test connection** saves only the settings it tested; if you change one while it runs, it asks you to test again.

## Copying and allowing domains

Copying a blocked domain hands it to `wl-copy` on its standard input, and **Allow** passes it to the helper in its environment, so neither appears on a command line other local users can read. **Allow** asks for a second click, and that click counts only for the Pi-hole and settings the domain was listed under; while it waits, the full domain is shown.
