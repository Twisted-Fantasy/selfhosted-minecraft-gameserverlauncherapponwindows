# MC Server Launcher

A Windows desktop app for creating, running and **publicly hosting** Minecraft Java servers from your own PC, with plugins or mods.

## Features

- **Pick your server software:** Paper (recommended), Purpur and Spigot for plugins, or Fabric for mods.
- **Pick any Minecraft version.** The app pulls the current version list for each server type, from the old 1.x releases up to the newest 26.x ones.
- **Separate folder per server.** Each server keeps its own world, plugins/mods and settings in its own folder. The default location is `Documents\MC Server Launcher\servers` and you can change it.
- **Easy plugins and mods:**
  - Search [Modrinth](https://modrinth.com) inside the app. Results are filtered to your server type and version, and installing one also installs the plugins or mods it requires.
  - Drag and drop `.jar` files to install them, tick the box to turn one on or off, or click the bin to delete it.
  - New Fabric servers get Fabric API installed automatically.
- **Resource control:**
  - Maximum and starting RAM sliders that show how much memory stays free for Windows.
  - Limit how many CPU threads the server can use, and set its process priority (Low to High).
  - JVM tuning with Aikar's flags (PaperMC's recommended settings), or your own Java arguments.
  - Live CPU, RAM and player-count readouts.
- **Shows your server IP:** your public IP for friends, your LAN IP for people on the same network, and `localhost` for you, each with a copy button.
- **Public hosting help:**
  - Opens the port on your router automatically via UPnP when the server starts.
  - Adds a Windows Firewall rule with one click (Windows asks for admin permission).
  - A "reachable from the internet" test.
  - Detects CGNAT, where your ISP blocks port forwarding, and suggests [playit.gg](https://playit.gg) instead.
- **Java is handled for you.** The app downloads the right Eclipse Temurin Java for each version: Java 25 for 26.x, 21 for 1.20.5 to 1.21.x, 17 for 1.17 to 1.20.4, and older Java for older versions.
- **Live console:** send commands, scroll back through earlier commands with the arrow keys, and kick players with one click.
- **Built-in settings editor:** common `server.properties` options (game mode, difficulty, whitelist, PvP, view distance…) plus an editor for every other key.
- **Safe shutdown:** sends `stop` so the world saves, can restart the server automatically if it crashes, and stops all running servers safely when you close the app.

## Download and install

1. Go to the **Actions** tab (or **Releases** for tagged versions) and download the **MC-Server-Launcher-Windows** artifact.
2. Run `MC Server Launcher Setup x.y.z.exe` to install, or `MC-Server-Launcher-Portable-x.y.z.exe` to run without installing.
3. Windows SmartScreen may warn about an unsigned app. Click **More info**, then **Run anyway**.

## Hosting a server

1. Click **+ New server**, give it a name, choose the software and version, set the RAM and accept the EULA.
2. Press **Start**. The first start downloads Java, which takes about a minute.
3. Open **Network & IP**, then:
   - click **Allow** next to Windows Firewall
   - make sure router port forwarding shows green
   - press **Test**
4. Give friends the address shown next to **Friends join with**.

If friends can't join, the Network tab includes step-by-step help for manual port forwarding, CGNAT and dynamic IPs.

## Development

```bash
npm install
npm start          # run the app
npm test           # unit tests
npm run dist       # build the Windows installer and portable exe into dist/
```

`.github/workflows/build.yml` builds the Windows installer on every push to `main` and attaches the `.exe` files to a GitHub release when you push a `v*` tag.

### Project layout

| Path | Purpose |
| --- | --- |
| `src/main/main.js` | Electron main process: window and IPC API |
| `src/main/providers.js` | Version lists and jar downloads for Paper (Fill API), Purpur, Spigot (BuildTools) and Fabric |
| `src/main/java.js` | Downloads the right Temurin Java runtime |
| `src/main/runner.js` | Server process: console, RAM/CPU limits, stats, player tracking, auto-restart |
| `src/main/servers.js` | Per-server folders and `launcher.json` settings |
| `src/main/network.js` | LAN/public IP, UPnP port forwarding, Windows Firewall, reachability check |
| `src/main/modrinth.js` | Modrinth search and install with dependencies |
| `src/renderer/` | User interface (HTML/CSS/JS) |

## Notes

- **Spigot** can't be downloaded directly, so the launcher builds it with the official BuildTools. The first build of each version takes 5–10 minutes; after that the build is cached.
- **Fabric** servers only need mods that are marked *server-side*. Players need client mods only when a mod says so.
- Running a public server exposes your IP address to players. Keep `online-mode=true`, and use a whitelist for private servers.
