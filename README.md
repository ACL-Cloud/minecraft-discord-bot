<p align="center"><a href="https://aclclouds.com/en/games/minecraft"><img src="https://raw.githubusercontent.com/ACL-Cloud/.github/main/profile/assets/aclclouds-logo.png" alt="ACLClouds" width="96"></a></p>

**English** · [Français](https://github.com/ACL-Cloud/bot-discord-minecraft) · [Español](https://github.com/ACL-Cloud/bot-discord-minecraft-espanol)

# Minecraft Discord Bot: live server status, whitelist and RCON

**Minecraft Discord Bot** is a free, open-source (MIT) Discord bot for Minecraft servers, written with discord.js v14 for Node.js. It posts a **Minecraft server status** panel that updates itself (online/offline, player count, player list, version, MOTD, ping), shows the player count in a voice channel name and in the bot status, announces joins, leaves and downtime, and lets your staff manage the **whitelist from Discord** through **RCON** with role permissions. It supports **Java and Bedrock** (including Geyser), several servers at once, and an optional chat bridge between Discord and the game. It needs only one dependency and runs in under 100 MB of RAM, so it fits on the [free Discord bot hosting of ACLClouds](https://aclclouds.com/en/bots).

[![Host on ACLClouds](https://img.shields.io/badge/Host%20on-ACLClouds-2f6fde?style=for-the-badge)](https://aclclouds.com/en/games/minecraft)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node.js 20.12+](https://img.shields.io/badge/node-%3E%3D20.12-339933.svg)](https://nodejs.org/)
[![discord.js v14](https://img.shields.io/badge/discord.js-v14-5865F2.svg)](https://discord.js.org/)
![Java and Bedrock](https://img.shields.io/badge/Minecraft-Java%20%7C%20Bedrock-62b47a.svg)

## Features

| Feature | What it does |
| --- | --- |
| Live status panel | One message per server, edited only when something changes: online/offline, players `12/50`, names of connected players, version, MOTD, ping, time of the last change. |
| Java + Bedrock | Java Edition through the Server List Ping (works on every server since 1.7, no plugin). Bedrock Edition through the RakNet ping (Bedrock Dedicated Server, Geyser, PocketMine, Nukkit). |
| Full player list | Server List Ping only shows 12 names. The bot uses Query or RCON `list` when available to get every name. |
| Player counter | Renames a voice channel to `12/50 players` (within Discord's limit of 2 renames per 10 minutes) and shows the count in the bot status. |
| Notifications | Join and leave messages, server down / back online alerts (after two failed pings, so no false alarms), server started/stopping and advancements from the log. |
| Whitelist from Discord | `/whitelist add`, `remove`, `list`, `on`, `off` through RCON. |
| Account linking | `/link <name>`: members link their Discord account to their Minecraft name and are added to the whitelist. One name per member; changing name removes the old one. Can be limited to a role (for example "Member" or "Subscriber"). |
| Role permissions | Whitelist roles (`/whitelist`, `/kick`), console roles (`/rcon`, `/say`), optional link roles. Administrators can always use everything. |
| RCON console | `/rcon <command>` runs any console command and shows the answer, also long ones split in several packets. |
| Chat bridge | Discord to game through RCON `tellraw`. Game to Discord by reading `logs/latest.log` when the bot runs on the same machine. |
| Several servers | Watch a survival, a creative and a Bedrock server from one bot, each with its own channels and roles. |
| 3 languages | English, French, Spanish. Replies follow each member's Discord language; the panel uses the language you choose. |
| Light | Only `discord.js` as dependency; the Minecraft protocols are implemented in the bot (about 600 lines, tested). Caches are kept empty: under 100 MB of RAM. |

## Contents

- [Quick start](#quick-start)
- [How the bot reads your server](#how-the-bot-reads-your-server)
- [1. Create the Discord application](#1-create-the-discord-application)
- [2. Prepare the Minecraft server](#2-prepare-the-minecraft-server)
- [3. Configure the bot](#3-configure-the-bot)
- [4. Start it](#4-start-it)
- [5. Set up the channels from Discord](#5-set-up-the-channels-from-discord)
- [Commands and permissions](#commands-and-permissions)
- [Host the bot for free on ACLClouds](#host-the-bot-for-free-on-aclclouds)
- [Host your Minecraft server on ACLClouds](#host-your-minecraft-server-on-aclclouds)
- [Run it with Docker or on a VPS](#run-it-with-docker-or-on-a-vps)
- [Several servers (servers.json)](#several-servers-serversjson)
- [Configuration reference](#configuration-reference)
- [Chat bridge](#chat-bridge)
- [Security](#security)
- [FAQ](#faq)
- [Development and tests](#development-and-tests)
- [Related](#related)
- [License](#license)

## Quick start

```bash
git clone https://github.com/ACL-Cloud/minecraft-discord-bot.git
cd minecraft-discord-bot
npm ci
cp .env.example .env      # set DISCORD_TOKEN, MC_HOST and, for the whitelist, RCON_PASSWORD
npm run dry-run           # checks the config and pings your server without connecting to Discord
npm start
```

Then, in Discord: `/setup status channel:#server-status`. The panel appears and updates itself.

No Discord token yet? `npm start` with an empty `DISCORD_TOKEN` runs the dry run: you see exactly what the panel will show.

## How the bot reads your server

The bot uses up to four sources, from the simplest to the most complete. Only the first one is required.

| Source | Edition | What it gives | What you need |
| --- | --- | --- | --- |
| Status ping | Java, Bedrock | Online/offline, players `x/y`, version, MOTD, ping, up to 12 names (Java) | Nothing: the same request as the multiplayer screen |
| Query | Java | Full player list, plugins, map | `enable-query=true` in server.properties, UDP port reachable |
| RCON | Java | Full player list, whitelist, kick, say, console, Discord to game chat | `enable-rcon=true`, a password, TCP port reachable |
| Log file | Java, Bedrock | Game chat to Discord, advancements, instant join/leave, started/stopping | Bot on the same machine as the server (or the logs folder mounted) |

Bedrock Dedicated Server has no RCON and no Query: you get status, player count and online/offline alerts, plus join/leave with the log file. If your Java server runs Geyser, configure it as Java and you get everything, Bedrock players included (their names start with `.` with Floodgate).

## 1. Create the Discord application

1. Open the [Discord Developer Portal](https://discord.com/developers/applications) and click **New Application**. Give it a name, for example "Minecraft".
2. In the **Bot** tab, click **Reset Token**, copy the token and keep it for `DISCORD_TOKEN`. Never share it and never put it in Git.
3. Still in the **Bot** tab, under **Privileged Gateway Intents**: leave everything off, unless you want Discord messages sent to the game (chat bridge). Then turn on **Message Content Intent**.
4. In the **OAuth2** tab, use the URL generator with the scopes `bot` and `applications.commands`, and the permissions **View Channels**, **Send Messages**, **Embed Links** and, for the voice channel counter, **Manage Channels**. Or use this link with your application ID:

   ```text
   https://discord.com/oauth2/authorize?client_id=YOUR_APPLICATION_ID&scope=bot+applications.commands&permissions=19472
   ```

5. Open the link and add the bot to your Discord server.
6. Optional but handy: turn on **Developer Mode** in Discord (User Settings > Advanced). Right click your server, a channel or a role to **Copy ID**. Put the server ID in `GUILD_ID` so slash commands show up immediately.

## 2. Prepare the Minecraft server

For the status panel alone, there is nothing to do: the bot pings the address players use.

For the whitelist, `/link`, `/kick`, `/say`, `/rcon` and the full player list, turn on RCON in `server.properties` (Java Edition), then restart the server:

```properties
enable-rcon=true
rcon.port=25575
rcon.password=use-a-long-random-password
# Optional: full player list without RCON
enable-query=true
query.port=25565
```

- Use a long random password (for example `openssl rand -hex 24`). RCON gives full console access.
- The RCON port (TCP) must be reachable from where the bot runs. If the bot runs on the same machine, use `RCON_HOST=127.0.0.1` and keep the port closed in the firewall.
- `query.port` can be the same number as the game port: Query uses UDP, the game uses TCP.
- On Paper, Spigot, Purpur, Fabric and Forge these settings are the same. For BungeeCord or Velocity, point the bot at the backend server (RCON is per backend) and use the proxy address for the status ping.

## 3. Configure the bot

Copy `.env.example` to `.env` and fill it in. For one server, the minimum is:

```dotenv
DISCORD_TOKEN=your-bot-token
GUILD_ID=your-discord-server-id
BOT_LANGUAGE=en

MC_NAME=Survival
MC_EDITION=java
MC_HOST=play.example.com
RCON_PASSWORD=the-password-from-server.properties
WHITELIST_ROLE_IDS=id-of-your-staff-role
CONSOLE_ROLE_IDS=id-of-your-admin-role
```

`MC_PORT` can stay empty for a Java server: like the game, the bot then follows the `_minecraft._tcp` SRV record and falls back to 25565. For Bedrock, the default port is 19132.

Every variable is described in [Configuration reference](#configuration-reference). For several servers, see [servers.json](#several-servers-serversjson).

## 4. Start it

Node.js 20.12 or newer is needed (22 recommended).

```bash
npm ci
npm start
```

The console shows:

```text
INFO  logged in as Minecraft#1234, watching survival
INFO  10 slash commands registered on guild 123456789012345678
```

`npm run dry-run` (or an empty `DISCORD_TOKEN`) checks the configuration, pings each server once and prints the panel as JSON, without connecting to Discord. Use it to test the address and the ports first.

## 5. Set up the channels from Discord

You need the **Manage Server** permission. Each command takes an optional `server` option when the bot watches several servers.

| Command | Result |
| --- | --- |
| `/setup status channel:#status` | Posts the live status panel there. It is edited in place; delete it and the bot posts a new one. |
| `/setup events channel:#minecraft` | Joins, leaves, server down / back online, advancements. |
| `/setup chat channel:#minecraft-chat` | Chat bridge with the game (see [Chat bridge](#chat-bridge)). |
| `/setup counter channel:🔊 Players` | The voice channel name becomes `12/50 players`. |
| `/setup disable feature:...` | Turns one of these off. |

Channels set with `/setup` are saved in `data/state.json` and take priority over the IDs in `.env`.

## Commands and permissions

| Command | Who can use it | Needs |
| --- | --- | --- |
| `/status [server]` | everyone | - |
| `/players [server]` | everyone | - |
| `/link <name> [server]` | everyone, or link roles if set | RCON to add to the whitelist |
| `/unlink [server]` | the linked member | - |
| `/whitelist add\|remove <name>`, `list`, `on`, `off` | Administrator, Manage Server, whitelist roles, console roles | RCON |
| `/kick <name> [reason]` | same as whitelist | RCON |
| `/say <message>` | Administrator, console roles | RCON |
| `/rcon <command>` | Administrator, console roles | RCON |
| `/setup ...` | Manage Server | - |
| `/help` | everyone | - |

Player names are checked (3 to 16 letters, digits or `_`, with an optional `.` or `*` prefix for Geyser players) before any RCON command, so a name cannot carry a second command.

## Host the bot for free on ACLClouds

[ACLClouds](https://aclclouds.com/en/bots) has a free Discord bot plan (315 MB RAM, 0.25 vCPU, renewed for free every 4 days, no credit card). This bot uses well under 100 MB, so it fits.

1. Create an account on [aclclouds.com](https://aclclouds.com/en/bots).
2. In the client area, open **Discord bots** > **Create a bot**, pick the **Free offer**, the **Node.js** technology and a service name, then **Create for free**.
3. Send the code: in **Deployments**, upload a .zip of this repository (without `node_modules`, `.env` and `data`), or connect your GitHub fork in **Settings** to deploy on every push.
4. In **Startup**, paste the bot token in **Discord bot token** (stored encrypted as `DISCORD_TOKEN`). Leave the start command empty: the panel runs `npm start`. Add the other variables (`MC_HOST`, `RCON_PASSWORD`, `GUILD_ID`...) under **Environment variables**.
5. Open **Console** and click **Start**. The first start installs the dependencies with `npm ci`, then you see `logged in as ...`.
6. For several servers, create `servers.json` in the **Files** tab (passwords can stay in variables with `${NAME}`).
7. Renew the free plan every 4 days in **Settings** > **Renew** (possible during the last 2 days).

The bot and a Minecraft server hosted elsewhere are on different machines: use RCON and Query over the network, and leave `MC_LOG_FILE` empty (game chat to Discord needs the log file, see [Chat bridge](#chat-bridge)).

## Host your Minecraft server on ACLClouds

Need the Minecraft server itself? [ACLClouds Minecraft hosting](https://aclclouds.com/en/games/minecraft) runs Java and Bedrock servers 24/7 with Paper, Spigot, Purpur, Forge, Fabric and NeoForge, anti-DDoS protection, backups and a web panel. Plans start at 8 GB of RAM.

To connect this bot to a server hosted on ACLClouds:

1. In the server panel, open **Network** and add a port (additional ports come with paid plans). Note the IP and the new port.
2. In **Files**, edit `server.properties`: `enable-rcon=true`, `rcon.port=<the new port>`, `rcon.password=<a long password>`, and optionally `enable-query=true` with `query.port=<the game port>`.
3. Restart the server from the **Console**.
4. In the bot settings: `MC_HOST=<server address>`, `RCON_HOST=<server IP>`, `RCON_PORT=<the new port>`, `RCON_PASSWORD=<the password>`, `MC_QUERY_PORT=<the game port>`.
5. Run `/status`: the source of the player list shows in the dry run (`players from rcon` or `query`).

[![Host on ACLClouds](https://img.shields.io/badge/Host%20on-ACLClouds-2f6fde?style=for-the-badge)](https://aclclouds.com/en/games/minecraft)

## Run it with Docker or on a VPS

**Docker**

```bash
cp .env.example .env          # fill it in
docker build -t minecraft-discord-bot .
docker run -d --name minecraft-discord-bot --restart unless-stopped \
  --env-file .env -v "$PWD/data:/app/data" minecraft-discord-bot
```

Or `cp docker-compose.example.yml docker-compose.yml && docker compose up -d`. The compose file shows how to mount `servers.json` and the Minecraft `logs` folder read-only.

**systemd on a Linux VPS** (Debian/Ubuntu, Node.js 22 installed)

```ini
# /etc/systemd/system/minecraft-discord-bot.service
[Unit]
Description=Minecraft Discord bot
After=network-online.target

[Service]
WorkingDirectory=/opt/minecraft-discord-bot
ExecStart=/usr/bin/node index.js
Restart=always
User=minecraft

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now minecraft-discord-bot
journalctl -u minecraft-discord-bot -f
```

On the same VPS as the Minecraft server, set `RCON_HOST=127.0.0.1` and `MC_LOG_FILE=/path/to/server/logs/latest.log` (the `User=` must be able to read it) to get the full chat bridge. A [VPS from ACLClouds](https://aclclouds.com/en/vps) can run both.

## Several servers (servers.json)

When a `servers.json` file exists next to `index.js` (or at the path in `SERVERS_FILE`), it replaces the `MC_*` variables. Start from `servers.example.json`:

```json
{
  "servers": [
    {
      "id": "survival",
      "name": "Survival",
      "edition": "java",
      "host": "play.example.com",
      "queryPort": 25565,
      "rcon": { "port": 25575, "password": "${RCON_PASSWORD_SURVIVAL}" },
      "channels": { "status": "123...", "events": "123..." },
      "permissions": { "whitelist": ["role id"], "console": ["role id"], "link": [] }
    },
    { "id": "bedrock", "name": "Bedrock", "edition": "bedrock", "host": "pe.example.com", "port": 19132 }
  ]
}
```

- `${NAME}` is replaced by the environment variable `NAME`: keep passwords in `.env` or in the panel variables.
- `id` is what members pick in the `server` option of each command (up to 25 servers).
- Optional per server: `address` (shown on the panel), `language`, `iconUrl` (panel thumbnail), `logFile`, `chatPattern`, `linkWhitelist`, and `events` with `status`, `joinLeave`, `advancements`, `chatToDiscord`, `discordToMinecraft` set to `true` or `false`.

## Configuration reference

| Variable | Default | Meaning |
| --- | --- | --- |
| `DISCORD_TOKEN` | - | Bot token. Empty = dry run. |
| `GUILD_ID` | - | Register slash commands on this Discord server only (instant). Empty = global. |
| `BOT_LANGUAGE` | `en` | `en`, `fr` or `es`: panel, notifications, default replies. |
| `UPDATE_INTERVAL` | `60` | Seconds between checks (minimum 15). |
| `MC_NAME`, `MC_ID` | host | Name shown on the panel, id used in commands. |
| `MC_EDITION` | `java` | `java` or `bedrock`. |
| `MC_HOST`, `MC_PORT` | -, SRV/25565/19132 | Server address. |
| `MC_ADDRESS` | host[:port] | Address shown on the panel, if different. |
| `MC_QUERY_PORT` | - | Query port (Java). |
| `RCON_HOST`, `RCON_PORT`, `RCON_PASSWORD` | `MC_HOST`, `25575`, - | RCON. No password = no RCON. |
| `MC_LOG_FILE` | - | Path to `logs/latest.log` for chat, advancements, instant join/leave. |
| `MC_CHAT_PATTERN` | - | Regex with `(?<name>...)` and `(?<message>...)` groups for chat plugins that change the format. |
| `MC_ICON_URL` | - | Image URL for the panel thumbnail. |
| `STATUS_CHANNEL_ID`, `EVENTS_CHANNEL_ID`, `CHAT_CHANNEL_ID`, `COUNTER_CHANNEL_ID` | - | Channels (also settable with `/setup`). |
| `WHITELIST_ROLE_IDS`, `CONSOLE_ROLE_IDS`, `LINK_ROLE_IDS` | - | Role IDs separated by commas. |
| `LINK_WHITELIST` | `true` | `/link` also adds the name to the whitelist. |
| `NOTIFY_STATUS`, `NOTIFY_JOIN_LEAVE`, `NOTIFY_ADVANCEMENTS` | `true` | Notification switches. |
| `CHAT_TO_DISCORD`, `CHAT_TO_MINECRAFT` | `true` | Chat bridge directions. |
| `CHAT_BRIDGE` | auto | Force the Message Content intent on or off. |
| `SHOW_HOSTING_LINK` | `true` | Small hosting line at the bottom of `/help`. |
| `DATA_DIR` | `data` | Folder of `state.json` (panels, links, channels set with `/setup`). |
| `SERVERS_FILE` | `servers.json` | Multi-server file. |
| `DRY_RUN` | `false` | `true` = check and print, do not connect. |

## Chat bridge

- **Discord to Minecraft:** messages written in the chat channel are sent with `tellraw @a` as `[Discord] <Name> message`. Needs RCON and the **Message Content Intent** (Developer Portal > Bot). Line breaks are flattened, text is limited to 256 characters and sent as a JSON text component, so it cannot run commands.
- **Minecraft to Discord:** the bot follows `logs/latest.log` (it handles log rotation) and posts `**Name**: message`. Mentions are disabled, so nobody can ping `@everyone` from the game. Vanilla, Paper, Spigot, Purpur, Fabric and Forge formats are recognised. If a chat plugin changes the format, set `MC_CHAT_PATTERN`, for example `^\[[^\]]+\] (?<name>\w+) » (?<message>.*)$`.

The log file only works when the bot can read it: same machine, or the server's `logs` folder mounted read-only in the bot container.

## Security

- The token and RCON passwords live in `.env` or in your host's variables, never in Git (`.env`, `servers.json` and `data/` are in `.gitignore`).
- RCON is not encrypted. Keep the port closed to the internet when you can (same machine or private network), otherwise use a long random password.
- `/rcon` and `/say` are limited to Administrators and console roles; `/setup` needs Manage Server.
- Player names are validated before being placed in a command; newlines in any input are removed.
- Bot messages never ping anyone (`allowedMentions` is empty).

## FAQ

**How do I show my Minecraft server status on Discord?**
Install the bot, set `MC_HOST`, start it and run `/setup status` in the channel you want. The message updates itself every minute (configurable) and only when something changes.

**How do I show the Minecraft player count in a Discord channel name?**
Create a voice channel, then run `/setup counter channel:<that channel>`. Its name becomes `12/50 players`. Discord allows 2 renames per 10 minutes, so the name can lag a few minutes behind the panel.

**How do I manage the Minecraft whitelist from Discord?**
Turn on RCON in server.properties, set `RCON_PASSWORD`, then use `/whitelist add <name>`. To let members whitelist themselves, keep `LINK_WHITELIST=true` and tell them to run `/link <name>`; restrict it to a role with `LINK_ROLE_IDS`.

**Does it work with Bedrock Edition?**
Yes for status, player count, online/offline alerts and, with the log file, join/leave. Bedrock Dedicated Server has no RCON, so the whitelist commands only work for Java servers (including Java servers with Geyser, where Bedrock players join too).

**Why does the panel show only some player names?**
The Java status ping returns at most 12 names, and big servers often put text there instead. Turn on Query (`enable-query=true` + `MC_QUERY_PORT`) or RCON to get the full list.

**Does it work on Aternos, Minehut or other free hosts?**
The status panel works with any server reachable from the internet, while it is running. Whitelist, kick and console commands need RCON access, which many free hosts do not give.

**The bot says "RCON authentication failed".**
The password in the bot is not the `rcon.password` of server.properties, or the server was not restarted after the change.

**The bot says "connect ECONNREFUSED" or "timed out" for RCON.**
The RCON port is closed or wrong. Check `rcon.port`, the firewall and, on a hosting panel, that the port is assigned to your server.

**Slash commands do not appear.**
Set `GUILD_ID` to your Discord server ID: guild commands appear at once. Global commands can take a few minutes. Also check that the bot was invited with the `applications.commands` scope.

**Login fails with "disallowed intents".**
You set a chat channel but the **Message Content Intent** is off in the Developer Portal. Turn it on, or set `CHAT_BRIDGE=false`.

**How much RAM does it use?**
Under 100 MB on Node.js 22 (about 85 MB at start with discord.js loaded). It works on the 315 MB free bot plan of ACLClouds.

**Can I watch several servers?**
Yes, with `servers.json`. Each server has its own panel, channels and roles; commands get a `server` option.

## Development and tests

```bash
npm ci
npm test
```

The tests use Node's built-in runner (no extra dependency) and cover the Java status protocol (VarInt, frames split across TCP packets, nested text components, colour codes), the Bedrock RakNet pong, Query, RCON packet encoding and multi-packet answers, log parsing for vanilla, Paper, Forge and Bedrock Dedicated Server, the slash command handlers with role checks, and the Discord side (panel edits, counter rate limit, chat bridge). Network tests run against small fake servers on 127.0.0.1 that behave like vanilla. Binary fixtures are rebuilt with `node test/fixtures/make-fixtures.js`.

Code layout:

```text
index.js                  entry point (loads .env)
src/protocol/             java.js, bedrock.js, query.js, rcon.js, varint.js, text.js
src/minecraft/            monitor.js (polling + events), parsers.js, logtail.js
src/discord/              commands.js (slash commands), format.js (embeds, chat)
src/bot.js                Discord client, panels, counter, notifications, chat bridge
src/locales/              en.json, fr.json, es.json
```

Issues and pull requests are welcome.

## Related

- [discord-ticket-bot](https://github.com/ACL-Cloud/discord-ticket-bot): a support ticket bot with buttons, forms and transcripts
- [discord-ai-chatbot](https://github.com/ACL-Cloud/discord-ai-chatbot): an AI chatbot for your Discord server with OpenAI, Anthropic, Gemini or a local Ollama model
- [discord-giveaway-bot](https://github.com/ACL-Cloud/discord-giveaway-bot): giveaways with button entries, role and account-age requirements, bonus entries and fair draws
- [discord-verification-bot](https://github.com/ACL-Cloud/discord-verification-bot): image captcha verification, welcome messages, kick of unverified members and raid mode on join floods

## License

[MIT](LICENSE), by [ACLClouds](https://aclclouds.com/en/). Minecraft is a trademark of Mojang AB; this project is not affiliated with Mojang or Microsoft.
