# Publishing (for the owner)

Run everything in PowerShell from the project folder. Steps marked **PUBLIC** make something visible or live.

## One-time setup

**1. Set your GitHub name** (changes local files only)
```powershell
npm ci
npm run configure -- YOUR-GITHUB-USERNAME
```

**2. Make the update key** (local only)
```powershell
npm run update-key
```
Back up the private key it names. If it is lost, installed copies can't update themselves.

**3. Deploy the relay. PUBLIC.** Needs a free Cloudflare account.
```powershell
npm run relay:login
npm run relay:deploy
```
It finishes only when the live relay has answered, and saves the address in `config.json`.

**4. Create the repository. PUBLIC.**
```powershell
git init -b main
git add .
git commit -m "VATSIM Remote 2.0.0"
gh auth login
gh repo create VATSIM-Remote --public --source . --push
```

**5. Give GitHub the signing key** (stored as an encrypted secret)
```powershell
Get-Content "$HOME\VATSIM-Remote-private\update-signing-key.pem" -Raw | gh secret set UPDATE_SIGNING_KEY
```

**6. Turn on the iPhone app. PUBLIC.**
```powershell
gh api -X POST repos/ThatVatsimGuy/VATSIM-Remote/pages -f build_type=workflow
gh workflow run iphone-app.yml
```

## Every release

1. Raise the version with `npm version 2.0.1 --no-git-tag-version` and add a matching section to `CHANGELOG.md`.
2. Commit and push, then wait for the **Build** check to turn green.
3. Make a private draft: `gh workflow run release.yml`
4. Open **Releases**. Download the draft's installer and test it with a real vPilot disconnect.
5. **PUBLIC.** Edit the draft and press **Publish release**. Installed copies then offer the update.

If the iPhone app changed, run `gh workflow run iphone-app.yml`. If `relay/` or `shared/` changed, run `npm run relay:deploy`.

## Costs and limits

The relay is for everyone who uses your app, on your Cloudflare account. On the free plan it stops until midnight UTC if the
daily limit is reached. Watch usage in the Cloudflare dashboard.

## Removing the Windows warning

The installer isn't signed with a Windows publisher certificate. [SignPath Foundation](https://signpath.org/) offers free signing
to accepted open-source projects, which first needs an open-source licence. A paid certificate is the other way.
