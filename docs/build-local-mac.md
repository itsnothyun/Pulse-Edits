# Local Mac build (Pulse Edit.app)

How to build and install Pulse Edit on your own Mac so macOS folder access
survives rebuilds. Official releases are built by the private release job (see
[RELEASING.md](RELEASING.md)); this page is only for a local install.

```bash
bash scripts/prepare-resources.sh arm64   # once, or when the Python/media runtimes change
bash scripts/install-local-mac.sh         # build, sign, install to /Applications/Pulse Edit.app
```

The script quits the running app, keeps the old bundle until the new one has
launched, and never touches userData (`~/Library/Application Support/BridgeClip`).

## Why the signing identity must be stable

macOS remembers privacy answers (Desktop, Downloads, …) per app *designated
requirement*. An ad-hoc signature (`identity: -`) has no certificate, so its
designated requirement is the code hash (`cdhash H"…"`). Every rebuild changes
the hash, macOS sees a new app, and asks for each folder again.

Signed with a certificate, the requirement names the certificate instead of the
hash, for example:

```
identifier "com.bridgemind.bridgeclip" and anchor apple generic
  and certificate leaf[subject.CN] = "Apple Development: <name> (<id>)"
  and certificate 1[field.1.2.840.113635.100.6.2.1] /* exists */
```

That stays the same across rebuilds (and across renewals of an Apple Development
certificate, which keep the same name), so a folder allowed once stays allowed.
Check a build with `codesign -d -r- "/Applications/Pulse Edit.app"`.

## Which identity the script uses

1. `PULSE_SIGN_IDENTITY` (a name or SHA-1 from `security find-identity -v -p codesigning`).
2. The first **valid** `Apple Development: …` identity in the login keychain
   (free with an Apple ID in Xcode → Settings → Accounts). Preferred: it is
   trusted out of the box and codesign uses it without a keychain prompt.
3. A self-signed `Pulse Edit Local Signing` certificate, if you have no Apple
   Development identity:
   - Keychain Access → Certificate Assistant → Create a Certificate…
   - Name `Pulse Edit Local Signing`, Identity Type *Self-Signed Root*,
     Certificate Type *Code Signing*, Create.
   - Open the certificate → Trust → Code Signing: *Always Trust* (asks for your password once).
   Its requirement is `certificate leaf = H"<cert hash>"`, stable for as long as
   you keep that certificate.

The local entitlements (`build/entitlements.local.mac.plist`) add
`cs.disable-library-validation`: the bundled Python wheels' native libraries keep
their own signatures, and without it they fail to load ("different Team IDs").
Auto-update stays off for local builds.

## Folder access: what macOS allows

- Desktop and Downloads are separate protected folders. macOS has no API to ask
  for several folders in one dialog, so the app asks for both **back to back**
  from one "Allow access" button in the recent photos/videos list: one click,
  then *Allow* on each of the two macOS prompts. Pictures and Movies are not
  protected and are always listed.
- Until that step, Desktop and Downloads are left out of the scan, so no prompt
  appears in the middle of a scan (which used to leave the list half empty).
- Full Disk Access was not chosen: macOS cannot prompt for it. You would open
  System Settings, find or add the app, switch it on, authenticate and relaunch,
  and it grants far more than two folders.
- If a folder is turned off, the list shows an "Open Settings" button (Privacy &
  Security → Files and Folders). macOS sends no notification when a switch
  changes; the app checks again whenever its window is focused and rescans when
  access changed.

## Names

The bundle is `Pulse Edit.app` (electron-builder `productName`), so the Dock,
menu bar, About panel and notifications say Pulse Edit. Internal identity is
unchanged on purpose: the bundle id stays `com.bridgemind.bridgeclip` (macOS
folder access and the signing requirement key on it), and package.json
`productName` stays `BridgeClip`, because Electron derives `app.name` from it
and `app.name` names the keychain item that encrypts saved API keys
(`BridgeClip Safe Storage`) and the logs folder (`~/Library/Logs/BridgeClip`).
userData is pinned to `~/Library/Application Support/BridgeClip` in
`src/main/index.ts`. The default Library folder is `~/Pulse`; on first launch
after that change, `src/main/library-rename.ts` moves an existing `~/BridgeClip`
there once (rename, or a no-overwrite merge when both exist), rewrites stored
paths after backing them up under `<userData>/migrations/`, and leaves a custom
Library folder alone.
