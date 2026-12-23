# VATSIM Remote

**Disconnect vPilot from VATSIM with your iPhone, from anywhere.**

[**Download for Windows**](https://github.com/ThatVatsimGuy/VATSIM-Remote/releases/latest) · [Installation](docs/INSTALL.md) · [Troubleshooting](docs/TROUBLESHOOTING.md) · [Version history](CHANGELOG.md)

<p>
<img src="docs/images/iphone-connected.png" width="230" alt="iPhone showing VATSIM connected as BAW123 with a red Disconnect button">
<img src="docs/images/iphone-confirm.png" width="230" alt="iPhone asking to confirm disconnecting BAW123">
<img src="docs/images/iphone-disconnected.png" width="230" alt="iPhone showing Disconnected, confirmed by vPilot">
</p>

<img src="docs/images/pc-pairing.png" width="560" alt="PC page showing a pairing QR code with a two-minute countdown">

*Screenshots use sample data.*

> **VATSIM's rules still apply.** A pilot connection may never be unattended for more than 30 minutes, and under
> active ATC you need the controller's permission to step away
> ([Code of Conduct](https://vatsim.net/docs/policy/code-of-conduct) A9 and B3). This is a safety net, not a way to leave a flight running.

## Features

- A big red **DISCONNECT** button that works on Wi-Fi and mobile data
- Says DISCONNECTED only when vPilot itself has confirmed it
- **ATC alerts:** get a notification when a controller comes online near your flight, even with the app closed
- Live VATSIM, callsign, vPilot and PC status, and which controllers are near you
- Scan a QR code and your iPhone pairs by itself; no account, no VPN, nothing to configure
- Encrypted between your iPhone and your PC, so the relay in the middle can't read or send commands
- Opens no ports on your PC or router, and never asks for your VATSIM password
- Tells you about new versions and checks their signature before installing

## Requirements

- Windows 11, 64-bit (Windows 10 should also work)
- [vPilot](https://vpilot.rosscarlson.dev/)
- An iPhone with Safari
- [Handoff](https://github.com/sushiat/vpilot-handoff) 0.8.0 or newer. VATSIM Remote can install it for you.

Your PC must be on, awake and online for the button to work.

## Install

1. Open [**Releases**](https://github.com/ThatVatsimGuy/VATSIM-Remote/releases/latest) and download **VATSIM-Remote-Setup.exe**. You don't need a GitHub account.
2. Open the file. When it finishes, VATSIM Remote opens.
3. Follow the page to connect vPilot.
4. Press **Pair new phone** and scan the QR code with your iPhone's camera. It pairs by itself.
5. Tap **Share**, then **Add to Home Screen** to keep it as an app.

The [installation guide](docs/INSTALL.md) has every step, including what to do if Windows shows a warning.

## How it works

```mermaid
flowchart LR
  A[iPhone app] <-- encrypted --> B[Cloud relay] <-- encrypted --> C[VATSIM Remote on your PC] <--> D[Handoff plugin] <--> E[vPilot] <--> F[VATSIM]
```

The relay passes on messages it can't open. Only a phone you paired can create a command your PC accepts.
Details are in [Security design](docs/SECURITY-DESIGN.md).

## Building it yourself

```powershell
npm ci
npm run build
npm test
```

Source folders: `web` (iPhone app), `server` (PC service), `relay` (cloud relay), `shared` (encryption and messages),
`windows` (tray app and installer), `test`. Maintainers: see [Publishing](docs/PUBLISHING.md).

## Licence

Copyright © 2026 ThatVatsimGuy. All rights reserved. You may download and use the released app. The source code is public so
you can read it, but no permission is given to copy, change or redistribute it. Bundled open-source parts keep their own
licences, listed in `THIRD-PARTY-NOTICES.txt` in the installed app.

## Credits

Built on [Handoff](https://github.com/sushiat/vpilot-handoff) by sushiat. VATSIM Remote is an independent project. It is
not made or endorsed by VATSIM, the author of vPilot or the author of Handoff.
