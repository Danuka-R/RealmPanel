# RealmPanel

RealmPanel is your own control panel for **Minecraft Java Edition** servers. You install it once on an Ubuntu VPS, open a web page in your browser, and from there you create, start and manage Minecraft servers. There is also an Android app so you can watch your servers and run commands from your phone.

- Web panel: works in any modern browser on a computer, tablet or phone.
- Android app: installs on your phone, keeps your sign-in token encrypted on the device.
- Each user only sees **their own** servers. Administrators manage the panel and its users, but they cannot open other people's servers either.
- You decide what each person may do with **roles and permissions** (Owner, Admin, Moderator, Helper, Viewer, or your own custom roles). The panel and the Android app hide buttons a role cannot use, and the server checks every request again.
- There is **no default password**. The first time you open the panel it asks you to create the administrator account. You can add an authenticator app (two-factor login) in your account settings.

---

## Contents

1. [What you need](#1-what-you-need)
2. [Install on your VPS (one command)](#2-install-on-your-vps-one-command)
3. [First login and creating your first server](#3-first-login-and-creating-your-first-server)
4. [Using the panel](#4-using-the-panel)
5. [World templates, add-ons and server tools](#5-world-templates-add-ons-and-server-tools)
6. [Player lists and moderation](#6-player-lists-and-moderation)
7. [Security and access: 2FA, sessions and server protection](#7-security-and-access-2fa-sessions-and-server-protection)
8. [Roles and permissions (who can do what)](#8-roles-and-permissions-who-can-do-what)
9. [Panel security: HTTPS, firewall and one-click updates](#9-panel-security-https-firewall-and-one-click-updates)
10. [Google Drive backups (optional)](#10-google-drive-backups-optional)
11. [Android app: build an APK and install it](#11-android-app-build-an-apk-and-install-it)
12. [Updating RealmPanel](#12-updating-realmpanel)
13. [Moving to a new VPS / backing up the panel data](#13-moving-to-a-new-vps--backing-up-the-panel-data)
14. [Uninstalling](#14-uninstalling)
15. [Troubleshooting](#15-troubleshooting)
16. [Running from source (for developers)](#16-running-from-source-for-developers)
17. [Security notes](#17-security-notes)
18. [Project layout](#18-project-layout)

---

## 1. What you need

| Thing | Details |
| --- | --- |
| A server (VPS) | **Ubuntu 24.04**, root or `sudo` access. 2 GB RAM is enough for the panel plus a small Minecraft server; more is better. |
| Internet | The installer downloads Docker, Node.js 22 and the program's dependencies. |
| A Minecraft server port | Default `25565` (TCP + UDP). You choose the port for each server in the panel. |
| Panel port | Default `3001` (TCP). You can change it later in the panel settings. |
| A Google account | Only needed if you want Google Drive backups (optional). |
| An Expo account | Only needed to build the Android APK in the cloud with EAS (free tier is enough). |

The panel itself is a Node.js program managed by `systemd`. Each Minecraft server runs in its own Docker container with a memory limit, so the panel never has to install Java on your VPS directly.

---

## 2. Install on your VPS (one command)

Log in to your VPS over SSH as root (or a user with `sudo`).

### Step 1: Download and install RealmPanel

Run these three commands on the VPS, one at a time:

```bash
sudo apt-get update && sudo apt-get install -y git
sudo git clone https://github.com/Danuka-R/RealmPanel.git /root/realmpanel
sudo REALMPANEL_REPO=https://github.com/Danuka-R/RealmPanel.git REALMPANEL_BRANCH=main bash /root/realmpanel/install.sh
```

> **Note – `cd /root/realmpanel` says "Permission denied":** on Ubuntu the `/root` folder belongs to the `root` user and is private, so a normal login such as `ubuntu` cannot enter it. You do **not** need to `cd` into the folder. The third command runs the installer by its full path with `sudo`, and `REALMPANEL_REPO` stores the GitHub repository address so later updates know where to download from.

The installer copies the program to `/opt/realmpanel` and builds it there; the folder `/root/realmpanel` is only the starting copy. The third command is safe to run again later to update the panel.

**Other ways to install**

- **Upload a folder from your computer:** upload the project folder to `/root/realmpanel` on the VPS (for example with `scp` or WinSCP, using your server's public IP address as the host), then run `sudo bash /root/realmpanel/install.sh` by its full path. The same `/root` permission note applies.
- **Let the installer download the source directly (no clone first):** from any folder containing `install.sh`, run `sudo REALMPANEL_REPO=https://github.com/Danuka-R/RealmPanel.git REALMPANEL_BRANCH=main bash install.sh`.
- Use `REALMPANEL_BRANCH=<branch>` if you want a branch other than `main`.

### What the installer does (about 3–8 minutes)

1. Installs basic tools (`curl`, `git`, `rsync`, ...).
2. Installs **Docker** if it is not installed yet (using Docker's official install script) and starts it.
3. Installs **Node.js 22** if it is missing (from NodeSource).
4. Creates a dedicated system user `realmpanel` (no login shell) and lets it use Docker.
5. Copies the program to `/opt/realmpanel`, installs dependencies, builds the backend and the web panel (a prebuilt `web/dist` is reused when present).
6. Creates `/var/lib/realmpanel` for all of your data.
7. Installs the small privileged helper `/opt/realmpanel/scripts/realmpanel-net.sh` and allows it through a narrow `sudo` rule (`/etc/sudoers.d/realmpanel-net`). The panel uses it for the HTTPS certificate button, the firewall button and one-click panel updates. Mistake-proofing: if you prefer no helper at all, install with `sudo REALMPANEL_SYSTEM_OPS=0 bash /root/realmpanel/install.sh` – those three buttons then only save a preview/rules file and never touch the system.
8. Installs the `systemd` service `realmpanel` and starts it.
9. If `ufw` is installed, opens `3001/tcp`, `25565/tcp` and `25565/udp`.
10. Waits until the panel answers on `/api/health` and prints the address to open.

At the end you will see something like:

```
  RealmPanel is installed and running!

  Open the panel in your browser:

      http://203.0.113.10:3001
```

### Step 2: Open the port in your provider's firewall

Many VPS providers (Hetzner, DigitalOcean, AWS, Oracle, ...) have their own firewall or "security group" in addition to `ufw`. Make sure these are allowed there too:

- TCP `3001` – the web panel
- TCP + UDP `25565` – the default Minecraft port (and any other port you pick for a server later)

Then open the address the installer printed at the end in your browser: your server's public IP address followed by `:3001`, for example `http://203.0.113.10:3001`.

> **Tip – panel port:** if port 3001 is already used by something else, install with a different port: `sudo REALMPANEL_PORT=3005 bash /root/realmpanel/install.sh` (or `sudo bash /root/realmpanel/install.sh --port 3005`). Open that port in your firewall instead.

> **Tip – domain name and HTTPS (optional):** you can put a reverse proxy such as Caddy or Nginx in front of `http://127.0.0.1:3001`. Make sure it forwards WebSocket connections for `/api/ws/`. Afterwards set **Admin Panel → Panel settings → Public URL** to `https://panel.example.com` and open the panel through that address. This keeps the Google Drive redirect address stable.

---

## 3. First login and creating your first server

### Create the administrator account

The first time you open the panel you land on the setup page. Choose a username and a strong password and confirm it.

Password rules: at least **10 characters**, with at least one uppercase letter, one lowercase letter and one digit. There is no default account or password.

You are signed in automatically after setup.

### Create a server (3 steps)

Click **Create server** on the servers page.

**Step 1 – choose the server software**

| Type | Best for | Add-ons |
| --- | --- | --- |
| Paper | Most servers (fast, plugin support) – recommended | Plugins |
| Purpur | Paper with extra configuration options | Plugins |
| Vanilla | The plain official Minecraft server | None |
| Fabric | Modded servers | Mods |
| Forge | Modded servers (many big mod packs) | Mods |
| NeoForge | Newer modded loader | Mods |
| Custom JAR | Your own server `.jar` file | Depends on the jar |

**Step 2 – choose the version**

- The list is loaded live from the official source (Mojang, PaperMC, Purpur, Fabric, Forge or NeoForge).
- You can search the list, and switch on **snapshots** (experimental versions) if you want them.
- For Fabric, Forge and NeoForge you also pick the loader version.
- For **Custom JAR** you upload the `.jar` file and choose the Java version it needs.

RealmPanel picks the right Java version automatically:

| Minecraft version | Java |
| --- | --- |
| 1.16.5 and older | Java 8 |
| 1.17 | Java 16 |
| 1.18 – 1.20.4 | Java 17 |
| 1.20.5 and newer | Java 21 |
| 26.x | Java 25 |

**Step 3 – server details**

- **Name** – shown in the panel and the Android app.
- **Memory (RAM)** – how much memory the Minecraft server may use (for example 2048 MB).
- **Port** – the port players connect to. Use the "Suggest" button to get a free port (the first server usually gets 25565). Open the port in `ufw` and in your provider's firewall: `sudo ufw allow 25566/tcp && sudo ufw allow 25566/udp`.
- **Max players**, **MOTD** (the message in the server list), **online mode** (keep it on unless you really need a cracked/offline server), **difficulty**, **game mode**.
- **World type** – Normal, Flat, or Superflat with custom layers (for example `bedrock,2*dirt,grass_block`).
- **World template** – pick a ready-made starting world (Normal, or a Superflat preset such as Plains, Desert, Snow, Stone or Water) and, if you like, a **seed** (a short text or number that produces the same world every time). You can also change or save your own templates later on the server's **World** tab. Leave it on "Default" to use the world type you picked above.

Click **Create server**. RealmPanel downloads the server jar and prepares the folder. This runs in the background – you can watch the progress in the **Console** tab. When it finishes, the server is **Offline** and ready; press **Start**.

> **Memory tip:** leave some RAM for the panel, Docker and the operating system. On a 2 GB VPS, give Minecraft about 1024–1536 MB.

---

## 4. Using the panel

### The servers page

Shows every server you own with its live status, player count, CPU and memory. Each card has the power buttons you need right now (Start when offline; Restart, Stop and Kill when online). The **Account** page lets you change your own password.

### The server page

The top of the page shows the status, players, CPU/RAM and uptime, plus the power buttons:

- **Start** – start the server.
- **Stop** – ask Minecraft to shut down cleanly (saves the world first).
- **Restart** – clean stop, then start again.
- **Kill** – stop the container immediately. Only use it if Stop does not work; unsaved progress can be lost.

Underneath are tabs:

**Console**

- Live server output and a command box. Type a command such as `say hello` or `list` (a leading `/` is added if you forget it) and press Enter / Send.
- Live graphs for CPU and memory, and the list of online players.
- If an installation fails, the reason is shown here.

**Files**

- Browse the server folder (world, `plugins/`, `mods/`, `server.properties`, ...).
- Upload one or more files, create folders, rename, delete, edit text files in the built-in editor, download files.
- Everything is locked inside this server's own folder. Paths such as `../../other-server` are rejected, so no one can read or change files outside their own server.

**Plugins / Mods** (shown for server types that support them)

- Lists installed plugins or mods. You can upload `.jar` files, switch them on or off (the panel renames the file, e.g. `EssentialsX.jar` → `EssentialsX.jar.disabled`), and delete them.
- **Browse Modrinth** searches Modrinth directly (no API key needed): icons, downloads, and only plugins/mods made for your server software and Minecraft version by default. Switch on **Show incompatible** to also see projects that do not (yet) support your version or loader – they are greyed out and cannot be installed by mistake.
- When you click **Install**, RealmPanel first shows exactly what will be installed, including required dependencies. Nothing is downloaded until you confirm.
- Add-ons installed from Modrinth show their source and version. When a newer compatible version exists you see an **Update** badge, the tab shows how many updates are waiting, and each add-on has an **Update** button to update it with one click.

**Players**

- Online players with Kick, Ban, OP and more.
- Operators, whitelist and banned players, with buttons to remove operator, remove from whitelist and pardon.
- You can also manage a player by typing their name (whitelist add, make op, ban).
- These actions send Minecraft console commands, so the server must be running.

**Backups**

- **Back up world** – saves the world folders into a zip (small and quick).
- **Full backup** – saves the whole server folder (world, plugins, mods, settings).
- Every backup can be downloaded, restored (stop the server first), uploaded to Google Drive, or deleted.
- A **world** backup restores only the world folders, so plugins and settings stay as they are. A **full** backup replaces the whole server folder.
- **Automatic backups:** switch on a daily backup at a time you choose, and how many automatic backups to keep (1–100). Times use the VPS clock.
- Before every version change RealmPanel automatically makes a **Pre-change** backup.
- Automatic and pre-change backups are pruned to your retention number. Backups you create yourself are never deleted automatically.
- Backups can be created while the server is running (a world backup needs the world folder to exist, so start a new server once before your first world backup). For the most consistent snapshot, stop the server before making a manual backup.

**Properties**

- A friendly form for the most important `server.properties` settings (MOTD, max players, online mode, difficulty, game mode, server port, world name and seed, view distance, PvP, whitelist, and more), and a **Raw file** mode for everything else.
- Changes are saved to disk immediately, but Minecraft only reads `server.properties` when it starts – **restart the server** to apply them. The port can only be changed while the server is stopped (the port field is locked while it runs, because the Docker container has to be recreated with the new port).

**Version**

- Change the server type or Minecraft version later. Stop the server first.
- RealmPanel makes a forced **Pre-change** backup before it starts, then downloads the new server jar. Your world, plugins, mods and settings are kept.
- Downgrading can break a world – the panel warns you before you confirm.

**Schedules**

- Add scheduled tasks: a **daily restart** at a time you choose, or run a **console command** at a set time or every few minutes.
- Tasks can be switched on/off and deleted. Times follow the VPS clock.

**World** – pick or save world templates, change the world type, flat layers or seed, and export or import a whole world as a zip file (section 5).

**Performance** – TPS and MSPT graphs (how smoothly the game runs), averages, and whether crash auto-restart is on.

**Datapacks** – upload `.zip` datapacks into the world, switch them on/off or delete them.

**Server security** – lockdown mode, whitelist-only joining, anti-bot limits (join speed, minimum play time), and proxy modes (Velocity, TCPShield, BungeeGuard) with a generated forwarding secret (section 7).

**Alerts** – Discord messages for crashes, joins and security events, crash auto-restart, JVM flags (Aikar's flags or your own arguments) and a custom server icon for the Minecraft server list (section 5).

**Settings**

- Server details (port, memory limit), **Clone server** (copies the world, plugins/mods and settings into a new server on a free port), and **Delete server**, which permanently removes the server folder, its backups and its Docker container after you confirm.

### The Admin Panel (administrators only)

Open it from the sidebar on the left (or the bar at the bottom on a phone) with **Admin Panel**. The tabs you see depend on your role:

- **Users** – create users, reset passwords, change roles, reset another user's two-factor login, delete users. A small password generator is built in.
- **Roles** – see every built-in role and create your own custom roles by ticking the permissions they should have (section 8).
- **Security** – blocked IP addresses, automatic blocking of repeated failed sign-ins (fail2ban-style), the security event log, HTTPS certificates, the firewall, and a Discord webhook for panel alerts (section 9).
- **Panel update** – check for a new RealmPanel version, update with one click and roll back if something went wrong (section 9).
- **Audit log** – who did what and when (sign-ins, server changes, file changes, backups, roles, security ...), filterable by group and action. The **Export CSV** button downloads the filtered list as a spreadsheet file; text that starts with `=`, `+`, `-` or `@` is prefixed with `'` so Excel/LibreOffice never run it as a formula.
- **Panel settings** – panel port, public URL, and Google Drive backups.
- **VPS stats** – CPU, memory, disk and uptime of the VPS.

**What "Admin" means:** administrators can manage panel users, panel settings and see the audit log. Servers still belong to the user who created them – even an administrator cannot open, control or read another user's server, files, console or backups. Only the **Owner** role can create, change or remove other Owner accounts. To share a server with someone, give that person a role with the permissions they need on their own account, or create the server under their account.

---

## 5. World templates, add-ons and server tools

This section explains the tools on each server's page in plain language. Everything here only works on **your own** servers, and only if your role has the matching permission (section 8).

### World templates, export and import (World tab)

- **Templates** are ready-made answers to "what should the world look like when it is created?" RealmPanel comes with built-in templates: **Normal world**, and Superflat presets (classic, desert, snowy, stone arena, ocean). When you create a server (or use the World tab), pick a template and the panel writes the world type, flat layers and seed into `server.properties`.
- **Seed** – a word or number that makes Minecraft generate the same world every time. Leave it empty for a random world. A seed only matters when the world is generated for the first time.
- **Custom templates** – type a name, choose the world type and flat layers, optionally a seed, and click Save. Your templates appear in the list for all of your servers and can be changed or deleted at any time. Built-in templates cannot be edited.
- **Export world** – zips the world folders into a file you can download (a copy is kept on the panel so you can download it again).
- **Import world** – upload a `.zip` that contains world folders (`world`, `world_nether`, `world_the_end`). RealmPanel first makes a safety backup of the current world, then replaces the world. Stop the server before importing so nothing is written during the swap.
- Minecraft only reads world settings when it creates a new world. To start over with a different template or seed, import an empty world or delete the world folder on the Files tab while the server is stopped.

### One-click add-on bundles (Plugins / Mods tab)

The **One-click add-ons** card installs a whole set of plugins at once, with all required dependencies, in versions that match your server software and Minecraft version:

| Bundle | What it does | Opens port |
| --- | --- | --- |
| **Geyser** (with Floodgate) | Lets Bedrock Edition players (phones, consoles, Windows) join your Java server | UDP `19132` |
| **ViaVersion** | Lets players on newer Minecraft versions join an older server | – |
| **Simple Voice Chat** | Proximity voice chat in game (players need the matching voice chat mod) | UDP `24454` |
| **BlueMap** | A live 3D map of your world in the web browser | TCP `8100` |

- A bundle shows which parts are already installed. Click **Install** and the panel lists what it will download; nothing happens until you confirm.
- After installing, open the shown ports in your firewall (section 9 makes this one click) and **restart** the server.
- Each installed plugin/mod row has buttons to switch it on/off, update it (when a newer compatible version exists), or remove it. Removing moves the file into the add-on history so you can see what happened, and installs are recorded in the history card too.

### Plugin safety check

Next to the add-on list, **Safety check** looks inside each installed jar without running it:

- **Checksum verified** – the file's SHA-512 still matches the checksum Modrinth published when it was downloaded. If it does not match, you get a clear warning.
- **Declared permissions** – plugins must list the permissions they want in their `plugin.yml`. The panel shows how many there are, highlights permissions that are on by default, and warns about plugins that ask for a lot or come from outside Modrinth.
- **Unknown source / missing metadata** – jars you uploaded yourself or files without a readable `plugin.yml` are marked so you know they were not checked against Modrinth.

### Datapacks (Datapacks tab)

- Upload a `.zip` datapack into the world's `datapacks` folder.
- Switch a datapack on or off by renaming it to `.zip.disabled` and back, or delete it.
- Run `/reload` in the console (or restart) after changing datapacks.

### TPS, MSPT and crash auto-restart (Performance and Alerts tabs)

- **TPS** (ticks per second) is how fast the game runs. 20 is perfect; below 15 feels laggy. **MSPT** is how many milliseconds the server needs for one tick – under 50 ms is healthy. Paper, Purpur and most forks print these numbers in the log, and RealmPanel turns them into a graph.
- **Crash auto-restart** (Alerts tab) starts the server again if it crashes, but only up to a chosen number of attempts within a chosen number of minutes, so a broken server cannot restart forever. The Performance tab shows how many automatic restarts were used recently.

### Discord alerts (Alerts tab)

- Create a webhook in Discord: **Channel settings → Integrations → Webhooks → New Webhook**, then copy the webhook URL.
- Paste it into **Discord alerts** and switch on what you want to hear about: **crashes**, **player joins**, and **security events** (blocked IPs, blocked joins, suspicious activity).
- **Send test message** sends a test message. The webhook URL is stored encrypted, is never shown again, and can be removed with one click.
- The Admin Panel has a separate webhook for panel-wide security alerts (section 9).

### JVM flags and server icon (Alerts tab)

- **Aikar's flags** are well-tested Java settings that reduce lag spikes on Paper and Purpur. Switch them on and restart the server.
- **Custom JVM arguments** let you add your own Java options (for example `-XX:+UseG1GC`). Every argument must start with `-`.
- **MOTD icon** – upload a 64×64 pixel PNG (under 64 KB) and it is written as `server-icon.png`, so your server shows a custom picture in the Minecraft server list. You can remove it again at any time.

### Clone a server (Settings tab)

- **Clone server** copies a stopped server (world, plugins/mods, settings) into a brand-new server with a new name and a free port. The original is not changed. Handy for a test copy before changing versions or adding risky plugins.

---

## 6. Player lists and moderation

Open the **Players** tab of a server. Unlike older versions of the panel, these lists come from the server's saved files, so they work **even while the server is offline**. Kicking and sending notices need the server to be online.

- **Online now** – everyone currently playing. Use **Kick**, **Mute** or **Ban** on a player. A reason can be given in the web panel.
- **Manage a player by name** – type an exact Minecraft name (1–16 letters, numbers or underscores) and add them to the **whitelist**, make them an **operator**, **mute** or **ban** them. Works for offline players too.
- **Whitelist** – players allowed to join when the whitelist is switched on (Properties tab, or **Whitelist enforced** in the Security tab). Remove entries with one click.
- **Operators** – players with OP rights and their level (1–4). **Deop** removes them.
- **Banned players** and **banned IP addresses** – with reason and expiry (temporary bans show "until …"). **Unban** removes them.
- **Muted players** – RealmPanel keeps its own mute list with optional duration. A muted player gets a message when a moderator mutes them; unmute removes the entry. The panel does not ship a chat plugin, so if you need chat itself blocked for muted players, use a chat plugin that reads these mutes – otherwise treat the mute list as your moderation log and use a plugin such as a chat manager.
- **Shared blacklist** – players and IP addresses on this list are kicked automatically from **all of your servers** when they try to join (enforced by the panel itself). Add a player or an IP, optionally with a reason; remove with the trash button. It is shared between you and your own servers only – other panel users have their own blacklist.
- **Player history** (web panel) – every kick, ban, op, whitelist change and mute is recorded, filterable by player and action.
- **Import / export** (web panel) – save your lists as a JSON file and load them into another server (merge or replace). Useful when moving to a new server.
- **UUID lookup** (web panel) – type a player name and RealmPanel asks Mojang for the account's UUID. Works for any signed-in user.

---

## 7. Security and access: 2FA, sessions and server protection

### Two-factor login (authenticator app)

1. Open **Profile & Security** in the web panel (in the sidebar under **Account**; on a phone it is the **Account** button in the bottom bar) and find **Two-factor authentication (2FA)**.
2. Click **Set up two-factor authentication**, scan the QR code with an authenticator app (Google Authenticator, Aegis, 1Password, …) or type the setup key by hand.
3. Enter the 6-digit code the app shows and click **Turn on 2FA**. RealmPanel shows **recovery codes** – save them somewhere safe (there is a copy button); each one works once if you lose your phone.
4. From then on, signing in asks for your password **and** a 6-digit code (or a recovery code). The Android app shows the code field automatically after the password step.
5. To turn it off, enter a current code and use **Turn off two-factor authentication**. If you lose both phone and recovery codes, another user with the **panel security** permission (usually an Admin or the Owner) can reset your two-factor login in **Admin Panel → Users** with the **Reset 2FA** button.

### Sessions (Profile & Security page)

- **Active sessions** lists every device signed in to your account, with when it signed in, when it was last seen, and the browser/device name. The current session is marked **This device**.
- **Sign out** next to a session signs that device out immediately. **Sign out other devices** signs out every other device. Changing your password also signs out every other session.

### Encrypted backups (Backups tab)

- Switch on **Encrypt new backups**. New backups are encrypted with AES-256-GCM (a random key stored in the panel's data folder) before they are written to disk or uploaded to Google Drive.
- Encrypted backups show an **Encrypted** badge. Restoring, downloading or deleting them through RealmPanel decrypts them automatically – you do not need to do anything differently.
- Backups made before you switch it on stay as normal zip files. If you copy a backup off the VPS, only RealmPanel can open an encrypted one.

### Server security (Server security tab and Players tab)

- **Lockdown mode** – blocks every new player who tries to join (for example during a bot attack). Players already online stay connected. Turn it off when the attack is over. There is also a **Turn on lockdown** button on the Players tab.
- **Whitelist enforced** – makes Minecraft itself only allow whitelisted players (`white-list=true` in `server.properties`, applied on the next restart).
- **Anti-bot protection** – switch on **Enable anti-bot protection**; the panel then watches joins itself: **Max joins per minute** (Joins that are too fast are kicked), **Minimum playtime before kick check (seconds)**, **Max connections per IP** and **Connection throttle (milliseconds)**. **Whitelist-only mode** also kicks players who are not on the whitelist while anti-bot protection is on.
- **Proxy mode** (for advanced users): **Direct connections (no proxy)**, **Velocity / modern forwarding**, **TCPShield (modern forwarding)**, or **BungeeGuard**. Choosing a proxy mode generates a random forwarding secret (shown once) and saves ready-made settings so your backend server only accepts players coming through your proxy. Use **Generate new secret** to replace it. You still need to run the proxy itself (or use TCPShield's service) – RealmPanel prepares the configuration and secret, it does not host the proxy.
- **Backup encryption** is described above.

---

## 8. Roles and permissions (who can do what)

RealmPanel has **one** permission system. Every action in the panel and the Android app is tied to a permission key such as `server.console` ("send console commands") or `server.addons.install` ("install plugins and mods"). Your role decides which keys you have, and the server checks the key again for every request — hiding a button in the app is only a convenience, never the protection.

### Built-in roles

| Role | What it can do |
| --- | --- |
| **Owner** | Everything, including panel administration, roles, and plugin install/remove. Only an Owner can create, change or remove another Owner. |
| **Admin** | Panel administrator: manages users, settings, roles, security and updates. Has every server permission, but cannot modify or delete Owner accounts. |
| **Moderator** | Runs servers day to day: create them, start/stop/restart/force-kill, console, properties, files, backups, worlds, players, datapacks, schedules, version changes, cloning, server security, alerts, and switching installed add-ons on/off. **Cannot** delete servers, install/remove/update plugins or mods (unless a custom role grants it), or use the Admin Panel. |
| **Helper** | Day-to-day help: view, start/stop/restart, console, properties, read/write files, backups, world tools, view add-ons, datapacks, players, schedules, clone, alerts. Cannot install or remove plugins, change versions, change security settings, or delete the server. |
| **Viewer** | Look only: server status, console (read-only – **cannot send commands**), file downloads, add-on list. |
| **User (full server access)** | The classic role from the first version: every server permission on their own servers (including creating servers), but no panel administration. |

"Server permissions" always apply **only to the user's own servers**. Even an Admin, Moderator or Helper gets "not found" for somebody else's server. Panel permissions (`panel.users`, `panel.roles`, `panel.settings`, `panel.audit`, `panel.drive`, `panel.security`, `panel.update`) are separate and only matter in the Admin Panel.

### Custom roles (Admin Panel → Roles)

1. Open **Admin Panel → Roles**. The page lists the built-in roles with how many users have them.
2. Click **New role**, give it a name and optional description, and tick the permissions it should have (grouped into *Panel* and *Server* permissions with plain-language labels).
3. Save. The role appears in the role list on the Users page and can be picked for any user.
4. Edit or delete a custom role at any time. Built-in roles cannot be changed. A role that is still assigned to users cannot be deleted until you move those users to another role.

The **Users** page shows each user's role, two-factor status, server count and permissions. Changing your own role or deleting yourself is blocked so you cannot lock yourself out; at least one administrator must always remain.

### How this looks in the Android app

The app uses the same permissions from your sign-in. Buttons you cannot use are hidden or disabled: for example a Viewer sees the console without a command box, a Helper does not see Install buttons for plugins, and a Moderator sees no Delete server button. The server still refuses anything a role is not allowed to do.

---

## 9. Panel security: HTTPS, firewall and one-click updates

These tools live in **Admin Panel → Security** and **Admin Panel → Panel update**. They need `panel.security` / `panel.update` permission. On a normal installation the installer enables the small helper script that performs the system changes. If you installed with `REALMPANEL_SYSTEM_OPS=0`, the buttons only save the preview files under `/var/lib/realmpanel/proxy/` and tell you nothing was applied.

### HTTPS with Let's Encrypt

1. Point your domain's **A** (and **AAAA** if you use IPv6) record at your VPS's IP address. Open ports **80** and **443** in your VPS provider's firewall.
2. In **Admin Panel → Security → HTTPS**, enter the domain (for example `panel.example.com`), optionally an email address for Let's Encrypt expiry notices, and choose **Caddy** (recommended – it gets and renews certificates fully automatically) or **nginx** (uses Certbot).
3. Click **Apply HTTPS**. RealmPanel shows the exact reverse proxy configuration it wrote and asks the helper to configure Caddy or nginx (and, with nginx, to get the certificate through Certbot). Without the helper the button reads **Save settings & generate config** and only saves the settings and shows the configuration.
4. When it succeeds, open `https://panel.example.com`. The panel remembers that HTTPS is on and which domain to use (and switches the Google Drive redirect address to `https://…`). Note that it keeps listening on its panel port; the proxy forwards `https://your-domain` to it.
5. To stop using HTTPS, click **Remove HTTPS**. The RealmPanel-managed proxy configuration (and for nginx the certificate) is removed; your panel goes back to plain `http://IP:PORT`.

If applying fails, the panel shows the last lines of the helper's output (common causes: DNS not pointing at the VPS yet, port 80 blocked, or the helper disabled).

### Firewall (ufw, iptables or nftables)

1. **Admin Panel → Security → Firewall** shows the rules RealmPanel would apply: SSH first (so you are never locked out), then port 80/443 when HTTPS is on (otherwise your panel port), every server port (TCP and UDP) from your servers, and extra ports such as UDP `24454` for Simple Voice Chat.
2. Change the SSH port if yours is not 22, check the panel port, pick the firewall tool installed on your VPS (**ufw** is the default on Ubuntu), tick **Allow HTTPS ports 80 and 443** when you use HTTPS, and click **Preview rules** to read exactly what will run.
3. Click **Apply firewall** and confirm. The helper applies the rules and turns the firewall on. Check that you still have an SSH session open in another window before closing anything.
4. After adding a server on a new port, come back and apply again so the new port is opened.

### Automatic blocking of failed sign-ins

- **Settings** on the Security tab: switch on automatic blocking, choose how many failed sign-ins from one IP address are allowed and for how many minutes that address is blocked. This works inside RealmPanel itself (no extra software) and is applied as soon as you save.
- **Blocked IPs** – add an address (with an optional reason) to block it from the panel and from the login page immediately, or remove it again. Blocked addresses get "This IP address is blocked" instead of a password prompt.
- **Security events** – a running list of refused sign-ins, automatic blocks, HTTPS/firewall changes, two-factor changes and similar. Panel-wide Discord alerts can be sent to a webhook configured here; it is encrypted and never shown again.

### Updating the panel with one click

- **Admin Panel → Panel update** checks `https://github.com/Danuka-R/RealmPanel` for updates by default (GitHub releases, with a fallback to the repository tags), so no environment variable is needed. It shows your installed version, the latest version and the release notes. Advanced users can override the check with `REALMPANEL_UPDATE_URL`.
- **Update to v…** asks the helper to run `update.sh` in the background: it downloads the new version from the configured repository (the official GitHub repository by default, or `REALMPANEL_REPO` / `REALMPANEL_BRANCH` if set), rebuilds, restarts the panel, and writes progress to `/var/log/realmpanel-update.log`. Before changing anything it saves a rollback copy of the program (not your data) in `/var/lib/realmpanel/.rollback/`. If the update fails, the helper restores that copy automatically. **Check again** re-checks the release source.
- **Roll back to previous version** restores that copy and restarts the panel. Your database, servers, worlds and backups in `/var/lib/realmpanel` are never touched by update or rollback.

---

## 10. Google Drive backups (optional)

Google Drive backups are switched off until an administrator connects a Google account. RealmPanel only asks for the `drive.file` permission: it can only see and manage the backup files it created itself (inside a folder called **RealmPanel Backups**), never the rest of your Drive.

You need a (free) Google Cloud project once. It takes about 5 minutes.

### Part A – In the Google Cloud Console

1. Go to <https://console.cloud.google.com/> and sign in with the Google account that should store the backups.
2. At the top, create a **New Project** (any name, for example `RealmPanel`) and make sure it is selected.
3. Open **APIs & Services → Library**, search for **Google Drive API**, open it and click **Enable**.
4. Open **APIs & Services → OAuth consent screen**:
   - User type: **External**, click **Create**.
   - App name: `RealmPanel`; enter your e-mail as support e-mail and developer contact; save and continue through the steps (no scopes need to be added – RealmPanel asks for `drive.file` itself).
   - **Test users:** while the app is in *Testing*, add the Google account you are signing in with. (In *Testing* mode Google expires the connection after 7 days. For long-term use, click **Publish app** to move it to *In production*; for a personal app that only you use this is fine.)
5. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**:
   - Application type: **Web application**.
   - Name: `RealmPanel`.
   - **Authorized redirect URIs → Add URI** and enter:
     `http://203.0.113.10:3001/api/drive/callback` – replace `203.0.113.10` with your server's public IP address. In other words: type the exact address you open the panel with, followed by `/api/drive/callback`.
     (If you use a domain or HTTPS, register that address instead, for example `https://panel.example.com/api/drive/callback`.)
   - Click **Create**. Copy the **Client ID** and the **Client secret**.

### Part B – In RealmPanel

1. Sign in as an administrator and open **Admin Panel → Panel settings**.
2. Scroll to **Google Drive backups**.
3. Paste the **Client ID** and the **Client secret** and click **Save**. (The secret is stored encrypted on your VPS and is never shown again after saving.)
4. If you use a domain or want the redirect address to be fixed, set **Public URL** first – use `http://` followed by your server's public IP address and `:3001` (for example `http://203.0.113.10:3001`), or your domain such as `https://panel.example.com`. The page shows the exact **redirect URI** you must register in Google Cloud; it must match the one in Part A.
5. Click **Connect Google Drive**, choose your Google account in the window that opens, and approve access. The page shows *Google Drive is connected as you@gmail.com*.

### Part C – For each server

1. Open the server → **Backups** tab → **Google Drive** card.
2. Switch on **Upload new backups to Google Drive**, choose **Keep last on Google Drive** (1–100, default 7) and click **Save Google Drive settings**.
3. From now on every new backup of this server (manual, automatic and pre-change) is uploaded to *RealmPanel Backups → your server* in Google Drive. Old Drive copies are pruned to the number you chose; local backups are not affected.
4. You can also upload any single backup with the cloud button in the backup list, restore a backup that only exists in Google Drive (stop the server first – the panel downloads it and restores it), or delete it from Drive.

To disconnect, use **Disconnect Google Drive** in **Panel settings**. The stored token is revoked and deleted. Backups that are already in your Google Drive stay there.

---

## 11. Android app: build an APK and install it

The app lives in the `android/` folder. It uses Expo SDK 58 (React Native) and is already configured with the package name `com.danukar.realmpanel`. You do **not** need Android Studio to build it – Expo's cloud service **EAS** builds the APK for you for free.

### Download the APK

Ready-made APKs are published on GitHub Releases: **<https://github.com/Danuka-R/RealmPanel/releases>**. Open the page on your phone, download the `.apk` file from the newest release and tap it to install (allow installing apps from this source the first time). If a release has no APK attached, build one yourself with the steps below.

### What the app can do

- Sign in by typing the panel address (your server's public IP address and port, with `http://` in front – for example `http://203.0.113.10:3001`), username and password. A **Test connection** button checks the address first. The session token is stored with encrypted secure storage (`expo-secure-store`).
- **Two-factor login:** if your account has an authenticator app switched on, the app asks for the 6-digit code (or a recovery code) after your password.
- **Role-aware buttons:** the app reads the permissions of your role from the panel and hides or disables what you may not use. For example a Viewer sees the console without a command box, a Helper sees no plugin install/remove buttons, and only roles with the matching permission see Start/Stop/Kill, backup changes or player actions. The server enforces the same permissions on every request.
- Server list with live status, player count, CPU/RAM, TPS, and **Start / Restart / Stop / Kill** buttons when your role allows them.
- **Crash and offline alerts**: the app checks your servers every few seconds while it is open in the foreground and shows a red alert when a server crashes or goes offline, or when an installation fails.
- Server page with tabs that depend on your role:
  - **Console** – live log, recent commands and (with the console permission) a command input.
  - **Stats** – TPS/MSPT numbers, a TPS graph and crash auto-restart information.
  - **Players** – online players with Kick / Ban / Mute, whitelist, operators, banned players and IPs, mutes, the shared blacklist, and "manage a player by name".
  - **Backups** – create a world or full backup, restore or delete a backup (local or Google Drive), and switch backup encryption on or off.
  - **Add-ons** – installed plugins/mods with enable/disable, update and remove buttons (permission-gated), one-click bundles, the plugin safety check, and a Modrinth browser that shows dependencies before installing.
  - **Alerts** – Discord webhook and alert switches, crash auto-restart and JVM flags.

### Build the APK with EAS (recommended)

You need [Node.js 22+](https://nodejs.org/) on your computer and a free Expo account (<https://expo.dev/signup>).

```bash
cd android
npm install
npm install -g eas-cli        # or use "npx eas-cli@latest" in place of "eas" below
eas login                     # enter your Expo account
eas build --platform android --profile preview
```

- The first time, EAS asks whether to create a project for you (for example `@your-name/realmpanel`). Answer **yes**. It writes the project ID into `app.json`.
- EAS generates and stores a signing keystore for your app and builds in the cloud. This takes roughly 5–15 minutes.
- When it finishes, the terminal shows a link and a QR code. Open the link, download the `.apk` file, transfer it to your phone (or scan the QR code with the phone), and install it. Android asks you to allow installing apps from this source the first time.
- The `preview` profile produces an installable **APK**. The `production` profile (`eas build --platform android --profile production`) produces an **AAB** for the Google Play Store and increments the version code automatically.

Later builds: run `eas build --platform android --profile preview` again from `android/`. The same package name and keystore are reused, so new versions install over the old app and keep working.

> If you change anything in `android/`, test it first with `npm run typecheck` and `npx expo export --platform android` (both run without an Android SDK), or with `npx expo start` and the Expo Go app on your phone.

### Alternative: build on your own computer

With Android Studio (Android SDK + JDK 17) installed:

```bash
cd android
npm install
npx expo prebuild --platform android
cd android
./gradlew assembleRelease
```

The APK is written to `android/android/app/build/outputs/apk/release/`. For a Play Store upload use `./gradlew bundleRelease`. (Expo's documentation explains how to configure your own release keystore for local release builds; EAS does this automatically.)

### First start in the app

1. Open the app. Type the panel address exactly as you open it in a browser: `http://`, then your server's public IP address and `:3001` (for example `http://203.0.113.10:3001`), or your HTTPS domain such as `https://panel.example.com`. You can leave out `http://` – the app adds it.
2. Tap **Test connection** (optional) – it should say *Connected to RealmPanel 1.0.0*.
3. Enter your username and password and tap **Sign in**. If two-factor authentication is on for your account, a code field appears – type the 6-digit code from your authenticator app (or a recovery code) and tap **Sign in** again.
4. Your servers appear after a second. Tap a server to open its console, stats, players, backups, add-ons and alerts (the tabs you see depend on your role).

> The app allows plain `http://` connections (for example `http://192.168.1.50:3001` on your home network). For use over the internet, HTTPS through a domain is recommended.

---

## 12. Updating RealmPanel

Your data in `/var/lib/realmpanel` (database, servers, worlds, backups, Google Drive connection, panel settings) is **never touched** by updates.

### From a checkout of the new version

Upload or clone the new version to a folder (for example `/root/realmpanel-new`), then:

```bash
cd /root/realmpanel-new
sudo bash update.sh
```

### Or let the updater download it

```bash
sudo REALMPANEL_REPO=https://github.com/Danuka-R/RealmPanel.git REALMPANEL_BRANCH=main bash /opt/realmpanel/update.sh
```

This downloads the newest code from GitHub and runs the updater from the installed copy, so it works from any folder (no `cd` needed). `update.sh` stops the panel, copies the new files to `/opt/realmpanel`, rebuilds the backend and web panel, re-installs the privileged helper, starts the service again and waits until `/api/health` answers. Your panel port is kept (including a port you changed in the panel settings). Running `sudo REALMPANEL_REPO=https://github.com/Danuka-R/RealmPanel.git REALMPANEL_BRANCH=main bash /root/realmpanel/install.sh` again does the same thing and additionally re-checks Docker, Node.js, the systemd unit and the firewall rules.

### From the panel itself (one click)

If the installer enabled the helper (the default), open **Admin Panel → Panel update** and click **Update to v…** (the page shows the newest version it found; **Check again** re-checks). Updates use the official GitHub repository by default, with no extra environment variables; `REALMPANEL_REPO` / `REALMPANEL_BRANCH` and `REALMPANEL_UPDATE_URL` can still override the source. The helper saves a rollback copy and runs the same `update.sh` in the background; progress is written to `/var/log/realmpanel-update.log`. If the update fails, the previous program files are restored automatically; you can also click **Roll back to previous version** (your data is never touched).

**Android app:** download the new APK from <https://github.com/Danuka-R/RealmPanel/releases> (or rebuild with EAS, section 11) and install it over the old one.

---

## 13. Moving to a new VPS / backing up the panel data

Everything RealmPanel knows is in **`/var/lib/realmpanel`**:

| Path | Contents |
| --- | --- |
| `realmpanel.db` | SQLite database: users, roles, sessions, servers, backups, schedules, settings, player lists, audit and security events |
| `secret.key` | Encryption key for the Google Drive tokens, Discord webhooks, two-factor secrets and encrypted backups (created automatically, permissions 0600) |
| `servers/<server-id>/` | Each server's folder: world, `server.properties`, plugins, mods, jars, datapacks |
| `backups/<server-id>/` | Local backup zip files (encrypted when backup encryption is on) |
| `proxy/` | Saved reverse proxy and firewall previews/rules written by the Security tab |
| `.rollback/` | Copy of the previous program files used by the panel's Roll back button (safe to delete) |

Keep `secret.key` with the data folder: without it encrypted backups, two-factor logins and saved webhooks cannot be read. Encrypted backups moved to another machine can only be decrypted with the same `secret.key`.

To take a full copy of the panel (including every server and backup), first stop the service so the database is consistent:

```bash
sudo systemctl stop realmpanel
sudo tar -czf /root/realmpanel-data-$(date +%F).tar.gz -C /var/lib realmpanel
sudo systemctl start realmpanel
```

Keep that archive somewhere safe – it contains your database and the key that decrypts your Drive tokens. To move to a new VPS: install RealmPanel there with the same steps in section 2, stop the service, unpack the archive into `/var/lib` (`sudo tar -xzf realmpanel-data-YYYY-MM-DD.tar.gz -C /var/lib && sudo chown -R realmpanel:realmpanel /var/lib/realmpanel`), start the service, then open each server and press **Start** once so its Docker container is created on the new machine.

---

## 14. Uninstalling

```bash
sudo bash /opt/realmpanel/uninstall.sh
```

The uninstaller stops and removes the service and `/opt/realmpanel`. **Before deleting anything else it asks you:**

```
Type yes to DELETE all of it as well, or just press Enter to KEEP your data:
```

- Press **Enter** (or anything other than `yes`): only the program and service are removed. `/var/lib/realmpanel` with your servers, worlds and backups stays, so running `install.sh` again brings everything back.
- Type **`yes`**: your data folder is deleted, RealmPanel's Minecraft Docker containers are removed, and the `realmpanel` system user is deleted. This cannot be undone.

For unattended use: `--keep-data` keeps the data without asking; `--delete-data` deletes it without asking. Docker, Node.js and the `ufw` rules are left in place (the script prints the commands to remove the rules).

---

## 15. Troubleshooting

**The panel page does not open**

- Check the service: `sudo systemctl status realmpanel` and the log: `sudo journalctl -u realmpanel -n 50 --no-pager`.
- Check on the VPS itself: `curl http://127.0.0.1:3001/api/health` should return `{"ok":true,...}`. If it works locally but not from your browser, a firewall is blocking port 3001 – check both `sudo ufw status` and your VPS provider's firewall/security group.
- If you changed the **Panel port** in the settings, use the new port.

**"Docker is not available" / starting a server fails with a Docker error**

```bash
sudo systemctl status docker
sudo usermod -aG docker realmpanel
sudo systemctl restart realmpanel
```

**A server stays on "Installing" or shows "Install failed"**

Open the server's **Console** tab – download errors are printed there (wrong version, network trouble, disk full). Check free disk space with `df -h` and Docker containers with `sudo docker ps -a`.

**A server does not start**

Look at the Console tab. The most common causes are too little memory for the chosen RAM limit, an unsupported Java/version combination (for custom jars), or a port that is already used by another server. Check `sudo docker logs realmpanel-<server-id>` and `free -m` on the VPS.

**Players cannot connect to a Minecraft server**

- Use your server's public IP address followed by a colon and the server's port, for example `203.0.113.10:25566` (the default port 25565 does not need to be typed).
- Open the port in both places: on the VPS (`sudo ufw allow 25566/tcp && sudo ufw allow 25566/udp` for port 25566) and in your provider's firewall.
- Make sure the server status is **Online**.

**The Android app cannot reach the panel**

- Type the address exactly as you open it in a browser, including the port: `http://` followed by your server's public IP address and `:3001` (for example `http://203.0.113.10:3001`). `localhost` on the phone means the phone itself.
- Try the address in the phone's browser first. If the page does not open there, the network or firewall is blocking it.
- If the panel is behind HTTPS, use `https://...`.

**Google Drive: "redirect_uri_mismatch" or the connection does not come back**

- The redirect URI in Google Cloud (Credentials → your OAuth client) must be exactly the address shown in **Admin Panel → Panel settings → Google Drive backups** (for example `http://203.0.113.10:3001/api/drive/callback`, where `203.0.113.10` is your server's public IP address). It must match the address you open the panel with – same IP or domain, same `http`/`https`, same port, no trailing slash.
- Set **Public URL** in the panel settings if you want it fixed.
- In *Testing* mode, the Google account must be added under **OAuth consent screen → Test users**; connections in Testing mode expire after 7 days unless you publish the app.

**The web build fails on a small VPS (out of memory)**

Build the web panel on a computer that has Node.js 22 (`cd web && npm install && npm run build`), then copy the whole project folder (including `web/dist`) to `/root/realmpanel` on the VPS and run `sudo bash /root/realmpanel/install.sh` again – the installer reuses the prebuilt `web/dist`. Alternatively add swap:

```bash
sudo fallocate -l 2G /swapfile && sudo chmod 600 /swapfile && sudo mkswap /swapfile && sudo swapon /swapfile
```

**I forgot my password**

Any other administrator can reset it under **Admin Panel → Users**. If the only administrator forgot the password there is no self-service reset in the panel; create another admin beforehand or reinstall while keeping the data folder if you must start over.

**Two-factor code is rejected or I lost my phone**

- Check that the phone's clock is set to automatic time – 6-digit codes are only valid for a short window.
- Use one of the saved recovery codes instead of the 6-digit code (each works once).
- If both are gone, an Admin or the Owner can reset your two-factor login in **Admin Panel → Users** (button next to the user). You can then sign in with just your password and set up the authenticator again.

**HTTPS or firewall buttons say "system changes are disabled" / "helper failed"**

- The buttons need the installer's helper: check that `/opt/realmpanel/scripts/realmpanel-net.sh` exists, `/etc/sudoers.d/realmpanel-net` exists, and the service has `REALMPANEL_SYSTEM_OPS=1` (`systemctl show realmpanel -p Environment`). Re-running `sudo bash /root/realmpanel/install.sh` from the current version repairs all three. If you deliberately installed with `REALMPANEL_SYSTEM_OPS=0`, the buttons only save preview files.
- For HTTPS: the domain's DNS must already point at the VPS, and ports 80 and 443 must be open in your provider's firewall. The error text shows the last lines from Caddy, nginx or Certbot.
- For the firewall: SSH is always the first allowed rule. If you changed your SSH port, enter the real one before applying; keep a second SSH session open while testing.

**One-click panel update fails**

Read `/var/log/realmpanel-update.log` (`sudo tail -n 80 /var/log/realmpanel-update.log`). The update needs `git` and internet access; it uses the official GitHub repository by default (`REALMPANEL_REPO` or `--repo` overrides it). If the new version starts but misbehaves, use **Roll back to previous version** in **Admin Panel → Panel update**, or run the upload steps in section 12 by hand.

**A button is missing in the web panel or Android app**

That usually means your role does not include the permission. Ask an Admin to check **Admin Panel → Roles** and your role on the **Users** page. A Viewer, for example, can watch the console but has no command box, and a Moderator does not see plugin Install/Remove buttons.

**World import or datapack upload is rejected**

- World imports must be a `.zip` containing world folders (`world`, `world_nether`, `world_the_end`), and the server should be stopped.
- Datapacks must be `.zip` files with a simple name (letters, numbers, `.`, `_`, spaces or `-`, up to 120 characters).
- MOTD icons must be a PNG of exactly 64×64 pixels and smaller than 64 KB.

**EAS build questions**

- Check which account you are signed in with: `eas whoami`.
- See your builds: `eas build:list`.
- The first build asks to create a project – accept it so the project ID is stored in `app.json`.

---

## 16. Running from source (for developers)

Requirements: **Node.js 22+**, npm, and (for real Minecraft servers) Docker. The panel can run without Docker for UI development by using a built-in fake runtime.

### Backend

```bash
cd backend
npm ci
npm run dev            # http://localhost:3001, restarts on file changes
```

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `REALMPANEL_DATA_DIR` | `./data` (in `backend/`) | Where the database, servers and backups are stored |
| `REALMPANEL_PORT` | `3001` | Default panel port (a port saved in the panel settings wins) |
| `REALMPANEL_HOST` | `0.0.0.0` | Listen address |
| `REALMPANEL_WEB_DIST` | auto-detected (`../web/dist`) | Folder with the built web panel |
| `REALMPANEL_RUNTIME` | `docker` | Set to `fake` to use the in-memory fake Minecraft runtime (no Docker needed) |
| `REALMPANEL_ALLOW_RESTART` | off | `1` lets the process restart itself after a port change (systemd does this automatically) |
| `REALMPANEL_MAX_UPLOAD_MB` | `1024` | Maximum upload size |
| `REALMPANEL_LOGIN_MAX_ATTEMPTS` / `REALMPANEL_LOGIN_WINDOW_MS` | `10` / 15 minutes | Login rate limit |
| `REALMPANEL_SESSION_DAYS` | `30` | How many days a sign-in stays valid |
| `REALMPANEL_LOG_LEVEL` | `info` | Log level |
| `REALMPANEL_SYSTEM_OPS` | off when running from source; set to `1` by `install.sh` | `1` enables the HTTPS, firewall and panel-update helper (`sudo -n /opt/realmpanel/scripts/realmpanel-net.sh`). Without it those buttons only save preview files |
| `REALMPANEL_REPO` / `REALMPANEL_BRANCH` | `https://github.com/Danuka-R/RealmPanel.git` / `main` | Git repository and branch used by one-click panel updates; override to update from your own fork |
| `REALMPANEL_UPDATE_URL` | `https://api.github.com/repos/Danuka-R/RealmPanel/releases/latest` | GitHub release API URL used by **Check for updates**; override for a custom repository |

Example without Docker: `REALMPANEL_RUNTIME=fake npm run dev` (PowerShell: `$env:REALMPANEL_RUNTIME='fake'; npm run dev`).

### Web panel

```bash
cd web
npm ci
npm run dev            # http://localhost:5173, /api and WebSockets are proxied to port 3001
npm run build          # production build into web/dist (served by the backend)
```

### Checks and tests

```bash
cd backend
npm run typecheck
npm run lint
npm test               # unit + integration tests (uses the fake runtime and temp folders)
npm run test:live      # optional: hits the real Mojang/PaperMC/Purpur/Fabric/Forge/NeoForge/Modrinth APIs (needs internet)

cd ../web
npm run typecheck
npm run lint
npm test               # render smoke test (providers, dashboard, error boundary)
npm run build

cd ../android
npm run typecheck
npx expo export --platform android     # verifies the JS bundle compiles
```

Or run everything at once from the project root (Linux/macOS/Git Bash): `bash scripts/verify.sh`.

### Android development

```bash
cd android
npm install
npx expo start         # scan the QR code with Expo Go, or press "a" for an emulator
```

The app's settings live in `app.json` (name, package `com.danukar.realmpanel`, icons, splash screen, cleartext HTTP for local panels) and `eas.json` (build profiles). App icons are generated by `node scripts/generate-icons.mjs`; the source images are in `android/assets/`.

---

## 17. Security notes

- **No default credentials.** Setup only works while no user exists, and passwords must be strong. Passwords are hashed with bcrypt (cost 12).
- **Sessions.** Sign-in returns a random token; only its SHA-256 hash is stored in the database. Signing out, changing a password or using **Active sessions → Sign out** revokes sessions. Tokens are sent as `Authorization: Bearer ...`; the console WebSocket authenticates with the token in the query string and checks the `server.console` / `server.view` permission too. Sessions expire after 30 days.
- **Two-factor authentication (optional).** TOTP secrets are stored encrypted and recovery codes are stored hashed. Enabling or disabling 2FA requires a current code; an administrator with `panel.security` can reset it for a locked-out user.
- **Roles and permissions.** One permission catalog is enforced on the backend for every route (panel and server permissions, and `owner` is required to change Owner accounts). Hiding buttons in the web or Android app is never the only protection. New servers, roles and permissions are covered by automated tests, including "a Moderator cannot install a plugin" and "a Viewer cannot send console commands".
- **Rate limiting and IP blocking.** Repeated failed sign-ins from one address are blocked for a while; with fail2ban-style protection switched on, the address is blocked for the chosen number of minutes. Blocked IPs are refused before the password is checked.
- **Strict per-user isolation.** Every server route checks that the server belongs to the signed-in user before it looks at permissions. Administrators do not get access to other users' servers, files, consoles or backups. Files are confined to the server folder with path checks, and zip restores are checked for path traversal ("zip slip"). The shared player blacklist, server tools and add-on bundles are scoped to the owner too.
- **Containers.** Each Minecraft server runs in its own Docker container with a memory limit and `--restart unless-stopped`. Player commands from the panel are sent through the container's console, never as shell commands.
- **Web hardening.** The web panel is served with a strict Content-Security-Policy (no inline scripts), `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors 'none'`, and `Referrer-Policy`.
- **Secrets at rest.** The Google OAuth client secret, Drive tokens, Discord webhook URLs, two-factor secrets and the backup encryption key are encrypted with AES-256-GCM using a random key stored in `/var/lib/realmpanel/secret.key` (mode 0600, inside the data folder only readable by the `realmpanel` user). They are never sent to the browser or written to logs. The Google Drive permission requested is `drive.file` only. Encrypted backups use the same key (`RPENC1` format, AES-256-GCM).
- **Privileged helper.** HTTPS, firewall and one-click panel updates run through `/opt/realmpanel/scripts/realmpanel-net.sh`, the only command the `realmpanel` user may run as root (`/etc/sudoers.d/realmpanel-net`, no password). The script validates every argument itself (domains, ports, emails, repository URLs, firewall JSON) and never runs text written by the panel as root. `REALMPANEL_SYSTEM_OPS=0` at install time removes the sudoers rule and keeps the stricter sandbox below.
- **Systemd sandboxing.** By default the service runs as the unprivileged `realmpanel` user with `NoNewPrivileges`, `ProtectSystem=full`, `ProtectHome`, `PrivateTmp` and may only write inside `/var/lib/realmpanel`. When the helper is enabled (`REALMPANEL_SYSTEM_OPS=1`, the installer default) the unit keeps `PrivateTmp`, `ProtectKernelTunables`, `ProtectControlGroups`, `LockPersonality` and `ReadWritePaths`, but allows `sudo` to run the helper so it can write proxy/firewall configuration in `/etc` and restart services.
- **Uploads and archives.** World imports, datapacks and add-on uploads are size-limited and checked (zip filenames validated, paths rejected on extraction, MOTD icon must be a 64×64 PNG under 64 KB).
- **Keep your own backups.** Backups stored only on the same VPS do not protect against losing the VPS. Use Google Drive backups or download important backups.

Because the panel controls Docker, the `realmpanel` system user can manage containers on the host – that is how it starts and stops Minecraft servers. Keep root access to the VPS limited to people you trust.

---

## 18. Project layout

```
realmpanel/
├── install.sh            One-command installer for Ubuntu 24.04
├── update.sh             Update in place, keeps all data
├── uninstall.sh          Removes the panel, asks before deleting data
├── package.json          Root scripts (typecheck, lint, test, build, verify)
├── scripts/verify.sh     Runs every check at once
├── scripts/realmpanel-net.sh  Root helper: HTTPS, firewall, panel update/rollback
├── backend/              Fastify + TypeScript API, SQLite, Docker control, backups, Modrinth, Drive
│   ├── src/
│   │   ├── permissions.ts  Permission catalog and built-in roles
│   │   ├── routes/       auth, users, roles, security, servers, server-tools, server-security,
│   │   │                 players, files, backups, addons, versions, admin, ws
│   │   ├── services/     auth, roles, security (2FA, sessions, HTTPS, firewall, updates), totp,
│   │   │                 servers, backups, players, tools (world, datapacks, TPS, templates),
│   │   │                 alerts, modrinth, drive, scheduler, audit, system
│   │   ├── minecraft/    server.properties handling, version/Java mapping
│   │   ├── runtime/      Docker runtime and fake runtime for tests/development
│   │   └── app.ts        Fastify app, security headers, static web serving
│   └── test/             Vitest test suite (permissions, roles, tools, security, players, ...)
├── web/                  React + Vite + TypeScript web panel
│   └── src/
│       ├── pages/        Login, setup, servers, create wizard, admin (users, roles, security,
│       │                 updates, audit, settings), server tabs
│       ├── components/   Layout, ErrorBoundary, charts, password form, UI kit
│       └── styles.css    Dark slate + teal design system
├── android/              Expo / React Native Android app (com.danukar.realmpanel)
│   ├── App.tsx           Navigation + providers
│   ├── src/screens/      Login (with 2FA), servers, server page (console, stats, players,
│   │                     backups, add-ons, alerts)
│   ├── app.json          Expo config (package name, icons, cleartext HTTP)
│   └── eas.json          EAS build profiles (preview APK, production AAB)
└── README.md
```
