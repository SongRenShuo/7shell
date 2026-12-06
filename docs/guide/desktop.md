# The Linux desktop workbench

A **Linux desktop** session opens on a desktop instead of a terminal. It is an ordinary SSH session
in every mechanical sense — the same open path, the same host-key question, the same vault fields,
and nothing installed or left behind on the machine — and the desktop is built out of what that
connection already answers.

Use it for a headless server you would otherwise drive by typing: it puts the files, the services,
the containers and the logs where a desktop puts them, without a graphical environment on the far
side.

## Open one

**New session → Protocol → Linux desktop**, then the address and authentication as any other SSH
session. The port defaults to 22, and a jump host, port forwards and recording are available exactly
as they are for plain SSH.

The first connection still stops on the host key question described in
[Getting started](getting-started.md#_3-answer-the-host-key-question). Nothing about the desktop
changes that, and trusting the key is what lets the desktop draw anything at all.

An existing SSH session can be given the desktop view by changing its protocol to **Linux desktop**;
nothing else about the session is touched.

## What is on the desktop

| Piece | What it does |
|---|---|
| Wallpaper | A backdrop, or a picture of your own |
| Icon grid | The doors: home, terminal, monitor, system information, trash, and the ones you add |
| Starter | The list of applications, searched as you type |
| Taskbar | One entry per open window in this session, plus the power actions |
| Widgets | Readings from the host, when they are switched on |
| Desktop menu | Right-click the wallpaper: add a shortcut, open the settings, tidy the icons |

**Icons** open on a double-click or <kbd>Enter</kbd>, and answer a right-click with their own menu.
The system doors — home and the trash — always stay, and hiding a door only takes its icon off the
desktop; it keeps working everywhere else.

**Shortcuts** are paths you add yourself, per session, and they are remembered in this window's own
storage rather than in the vault. Losing them costs the shortcuts until they are added again.

**Desktop settings** (right-click the wallpaper → **Desktop settings**) hold the backdrop — a built-in
wallpaper or a picture from this machine, with a colour and an opacity, filled or fitted — the icon
density, the taskbar alignment, whether the widgets are shown, and which doors are hidden.

## Open a window

Every window is the same surface the rest of the application already draws, opened on this
connection. From the starter, an icon, or the desktop's own menu:

- **Terminal** — a shell on the connection.
- **Files** — the file browser, at the session's home directory.
- **Monitor** — the host monitor: load, CPU, memory, swap, disks, processes, network and sockets.
- **System information** and **System panel** — what the machine says about itself, and the services,
  devices, accounts, interfaces, routes and journal tail, with service actions behind their gate.
- **Docker** — the Docker manager: containers, images, logs, an exec terminal, volumes, networks,
  Compose services and the cleanup centre.
- **Transfers** — what is moving, wherever it was started.
- **Trash** — the freedesktop trash at `~/.local/share/Trash`, over the session's own file channel.
- **Forwards** — what this machine is forwarding, and a place to add another.
- **Services** — systemd units, with their state.
- **Logs** — `tail` a file on the machine and watch it being written.
- **Batch** — one command, run on every host you pick.

Windows can be dragged, resized, maximised and minimised, and their positions are remembered per
session. **Show the desktop** clears them out of the way without closing anything.

> Closing a window closes what it holds. A window holding a terminal closes that terminal, and with
> it the tab underneath — this is the desktop's own rule and it is why the trash and the monitor are
> cheap to close while a terminal is not.

## Power actions

The taskbar carries **Restart** and **Shut down**. Each asks first, and the question says what goes
with the machine — every connection to it, this one included — because the machine runs its own
command. The policy matrix applies as it does everywhere else, and the action is written to the audit
log. Neither is ever issued silently.

## Hand the desktop to a browser

The tab's own action — **Open in browser**, in the tab's context menu and on the window's own bar —
moves the open desktop into your system browser. What it buys is memory: the desktop's rendering
moves into the browser's process tree instead of the application's.

What is worth knowing before using it:

- **The address is loopback only.** The application starts a listener on `127.0.0.1` on demand and
  answers nothing else. If port 4225 is taken it takes a port the system assigns.
- **The token is minted per application run** and travels in the URL's fragment (`#token=…`), so it
  never reaches the server, the address bar's query string or your history.
- **The application tab becomes a card**, not a closed tab. From the card you can copy the URL again,
  ask for a fresh one, or take the desktop back into the application.
- **Closing the browser tab ends the handover, not the connection.** The connection keeps running
  under the card, which is where you take it back. This is the one place the usual rule — closing a
  window closes its connection — does not apply, on purpose.
- **Left alone, the listener stops itself.** With no browser tab connected for two minutes it shuts
  down, so an idle handover costs nothing. Asking for a URL again starts it back up.
- **The browser's storage is its own.** The address is a different origin from the application's own
  window, so icon positions, the backdrop and window geometry are remembered separately in the two
  places; nothing is synchronised between them.
- **A lone <kbd>Meta</kbd> press usually opens the operating system's menu first**, so in a browser
  the starter answers to a lone <kbd>Alt</kbd> press as well. Both work; whichever the browser
  delivers is the one that opens it.

## Keys

The desktop's own keys are few, and none of them is configurable:

| Key | What it does |
|---|---|
| <kbd>Meta</kbd> or <kbd>Alt</kbd>, pressed and released alone | Open or close the starter |
| <kbd>Alt+Tab</kbd> / <kbd>Alt+Shift+Tab</kbd> | Cycle the windows, unless a terminal holds the focus |
| <kbd>Enter</kbd> | Open the icon the keyboard is on |
| <kbd>Escape</kbd> | Close a menu or a question |

A terminal holding the focus keeps its own keys: <kbd>Alt+Tab</kbd> is not intercepted there,
because the shell on the other end may be waiting for it. The application-wide shortcuts are separate
and listed in [Keyboard shortcuts](shortcuts.md).

## What it is not

The desktop is not a remote screen. There is no VNC, no pixel stream and no graphical session on the
machine — it is this application's own drawing of what the SSH connection can ask. A machine with a
real desktop environment, or a Windows machine, is the job of
[remote desktops](../architecture.md#remote-desktops) instead.
