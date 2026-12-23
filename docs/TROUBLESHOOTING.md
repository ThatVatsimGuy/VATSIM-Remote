# Troubleshooting

| What you see | What to do |
|---|---|
| **PC unreachable** (iPhone) | Check the PC is on, awake and online, and that the VATSIM Remote icon is near its clock. |
| **vPilot not running** | Start vPilot. If it is running, see "Handoff is not running". |
| **Not confirmed** | vPilot didn't answer, so you may still be connected. Check the VATSIM status in the app, then try again or check your PC. |
| **Handoff is not running** | Restart vPilot so it loads the plugin. This ends any VATSIM session, so do it when parked. |
| **Handoff is too old** | Install the latest version from [Handoff's releases](https://github.com/sushiat/vpilot-handoff/releases). |
| **Security check failed** | Handoff's certificate changed. Pair again only if you reinstalled Handoff or reset Windows. |
| **That code has expired or was already used** | Press **Pair new phone** on the PC. Each code works once, for 2 minutes. |
| **One last scan** (Home Screen app) | Press **Pair new phone** on the PC, then **Scan the QR code** in the app. |
| iPhone asks to pair again | Pairings end after 30 days without use, or when the phone is removed on the PC. The Safari page is replaced by the Home Screen app once that connects. |
| **Notifications are blocked** | iPhone **Settings > Notifications > VATSIM Remote > Allow Notifications**, then switch alerts on again. |
| The alert switch is grey | Open the app from your Home Screen, not Safari. Alerts need iOS 16.4 or newer. |
| No ATC alerts | Check that vPilot is connected, your PC is online and your iPhone isn't in a Focus or silent mode. |
| The camera won't open | iPhone **Settings > Apps > Safari > Camera**, or type the code instead. |
| The PC page won't open | Double-click **VATSIM Remote** on the desktop, then go to http://127.0.0.1:48801 |
| The update has a signature error | Don't install it. Please open an issue. |

**Lost your iPhone?** On your PC, open VATSIM Remote and press **Remove** beside it. It is cut off at once.

**Still stuck?** [Open an issue](https://github.com/ThatVatsimGuy/VATSIM-Remote/issues). The log is `%LOCALAPPDATA%\VATSIM-Remote\log.txt`.
Never post `settings.json` from that folder: it holds your private keys.
