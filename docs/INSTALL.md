# Installation guide

## 1. Install on your PC

1. Open the [latest release](https://github.com/ThatVatsimGuy/VATSIM-Remote/releases/latest).
2. Under **Assets**, click **VATSIM-Remote-Setup.exe**.
3. Open the downloaded file. It installs for your Windows user only and doesn't need an administrator.

**If Windows says "Windows protected your PC":** this appears because the installer has no paid publisher certificate.
Check that the file is genuine first. In PowerShell, run:

```powershell
Get-FileHash "$HOME\Downloads\VATSIM-Remote-Setup.exe"
```

The result must match the SHA256 on the release page (capital letters don't matter). If it matches, choose
**More info**, then **Run anyway**. If it doesn't, delete the file.

VATSIM Remote then runs near the clock and starts when you sign in to Windows. Double-click its desktop icon to open its page.

## 2. Connect vPilot

1. If the page offers **Install Handoff**, close vPilot, press the button and follow Handoff's installer.
2. Start vPilot. If Windows Firewall asks about vPilot, press **Cancel**: no port needs opening.
3. Press **Pair with Handoff**. Type the 6-digit code from the small window that appears. If you can't see it, press Alt+Tab.

## 3. Pair your iPhone

1. On the PC, press **Pair new phone**. A QR code appears for 2 minutes.
2. Point the iPhone's camera at it and tap the link. The phone pairs by itself and says **Connected to your PC**.
3. To keep it as an app, tap **Share**, then **Add to Home Screen**, then **Add**. In some iOS versions Share is behind the **•••** button. Then open VATSIM Remote from your Home Screen within 10 minutes.

The Home Screen app normally connects by itself the first time. If it says **One last scan**, press **Pair new phone** on the PC and scan once more from inside the app.
You only do this once. A phone stays paired as long as you open the app at least every 30 days.

## 4. Test it before you rely on it

1. Connect vPilot to VATSIM, parked at a gate, and stay at your PC.
2. Turn off Wi-Fi on the iPhone and press **DISCONNECT**.
3. Check that the iPhone says DISCONNECTED **and** that vPilot shows it is offline.

## 5. Turn on ATC alerts (optional)

1. Open VATSIM Remote from your **Home Screen**. iPhones don't allow notifications from a Safari tab.
2. Switch on **Alert me about new ATC** and tap **Allow**. A test notification arrives.

You are told when a control position (delivery to centre) that matters to your flight comes online while vPilot is connected.
Handoff decides which ones matter, using your position and flight plan. Stations already online when you join VATSIM are in
the list but don't send an alert. Alerts need your PC on and online, and iOS 16.4 or newer.

## Updating

When a new version is out, VATSIM Remote tells you. Open it and press **Update now**. Pairings and settings are kept.

## Removing it

Windows **Settings > Apps > Installed apps > VATSIM Remote > Uninstall**. It asks whether to delete your pairings too.
Handoff is a separate app in the same list.

## Optional: Tailscale instead of the relay

If you already use [Tailscale](https://tailscale.com/) and prefer no relay, install it on both devices with the same account, then run this once in PowerShell:

```powershell
& "$env:ProgramFiles\Tailscale\tailscale.exe" serve --bg 48800
```

Then open **Use Tailscale instead of the relay** on the VATSIM Remote page.
