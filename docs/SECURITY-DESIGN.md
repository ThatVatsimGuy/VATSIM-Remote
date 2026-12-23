# Security design

**Aim:** nobody except a phone you paired can disconnect you, even if the relay is hacked.

- **No open ports.** The PC connects outward to the relay over WSS. Its own two ports accept connections from the same PC only.
- **Pairing.** The PC makes a random 80-bit code, shown as a QR code and as text. It works once, for 2 minutes. Both sides use it to encrypt an exchange of public keys. The relay never sees the code. In the QR link it comes after `#`, which browsers don't send to websites.
- **Home Screen pass.** iPhones keep Safari and Home Screen apps apart. A phone just paired in Safari therefore gets one more code from the PC, over its encrypted connection, for its own icon. It works once, for up to 10 minutes, is replaced by a new one while the page stays open, and is cancelled if the phone is removed. The icon then replaces the Safari pairing and can't get passes itself. Until it is used, anyone given the page's full address could use it, so don't share that link.
- **Success messages.** Both screens say "Connected" only after an encrypted message from the other side has been checked.
- **Relay login.** Each PC has its own address, made from its public key, and signs a one-time number to use it. A phone needs a token signed by the PC (30 days, renewed while in use) and must also prove it holds its private key.
- **Commands.** Every connection gets new AES-256-GCM keys from ECDH P-256, using both long-term and one-time keys. Messages are numbered, so they can't be repeated, reordered or changed. A press more than 20 seconds late is ignored.
- **Keys.** The iPhone's private keys are created as non-exportable. The PC's are in `%LOCALAPPDATA%\VATSIM-Remote`, protected by your Windows account.
- **ATC alerts.** Your PC sends notifications straight to your phone maker's notification service, encrypted for that one phone. The service can deliver them but not read them. The PC accepts only the known services of Apple, Google, Mozilla and Microsoft, so a phone can't make it contact anything else. Alerts are off until switched on.
- **Two commands.** A phone can ask for status, for a disconnect, and to switch its own alerts on or off. It can't run programs, open files, send chat or tune radios.
- **Handoff.** The PC accepts only the exact certificate it saw when you paired with Handoff.
- **Updates.** Details are signed with an Ed25519 key and the installer must match its SHA-256. An update starts only when you press the button on the PC.

**What the relay's operator can see:** IP addresses, connection times and message sizes. They can block messages, which shows
as "PC unreachable", but can't read or fake them.

**What this can't protect against:** someone using your unlocked iPhone, malware on your PC or iPhone, or a dishonest change to
the web app itself by whoever controls this repository.

Report a security problem privately through the repository's **Security** tab.
