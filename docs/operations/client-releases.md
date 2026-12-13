# Client releases

Every client that embeds or tracks `clients/valise-cli` shares one version,
checked in CI by `test/clients/plugin-cli.test.ts`:

- `clients/valise-cli/package.json`
- `clients/valise-cli/version.mjs` (compiled into `valise --version`, `valise status --json`, `Valise.app`'s engine, and `clients/valise/cli/valise`)
- `clients/valise/.claude-plugin/plugin.json`
- `clients/valise/.codex-plugin/plugin.json`
- `clients/valise/.antigravity-plugin/plugin.json`
- `clients/valise-mac/Bundle/Info.plist` (`CFBundleShortVersionString`)

## Cutting a release

```sh
npm run release -- 0.16.0
git commit -am "Release v0.16.0"
git tag v0.16.0
git push origin main --follow-tags
```

`npm run release -- <X.Y.Z>` updates all six manifests, increments
`CFBundleVersion` in `Info.plist`, and runs `npm run plugin:cli` to rebuild
`clients/valise/cli/valise`.

Pushing a `v*.*.*` tag runs `.github/workflows/release.yml`, which:

1. Verifies version parity against the tag (`node scripts/release.mjs --check --tag vX.Y.Z`) and runs `npm run verify:ci`.
2. Builds `Valise.app` on `macos-15` (`npm run mac:test && npm run mac:build`), signs and notarizes it when Apple secrets are set, and archives `Valise-macos-vX.Y.Z.zip`.
3. Packs `valise-cli-vX.Y.Z.tgz` (and publishes to npm when `NPM_TOKEN` is set) and packages `valise-chrome-extension-vX.Y.Z.zip`.
4. Generates `SHA256SUMS.txt` and a Sparkle 2 `appcast.xml`, then publishes the GitHub Release with all assets attached.

## Optional signing and publish secrets

| Secret | Used for |
|---|---|
| `APPLE_DEVELOPER_ID` | `Developer ID Application: ...` codesign identity (hardened runtime + `clients/valise-mac/Bundle/valise-engine.entitlements`). Omitted: ad-hoc signed. |
| `APPLE_CERT_P12_BASE64`, `APPLE_CERT_PASSWORD` | Base64 `.p12` certificate imported into a temporary runner keychain. |
| `APPLE_NOTARY_KEY_BASE64`, `APPLE_NOTARY_KEY_ID`, `APPLE_NOTARY_ISSUER_ID` | App Store Connect API key for `xcrun notarytool submit` and `xcrun stapler staple`. |
| `NPM_TOKEN` | Publishes `clients/valise-cli` to npm on tag pushes. |

## Updating `Valise.app` locally from a checkout

```sh
PATH=/path/to/sea-node/bin:$PATH npm run mac:install
```

`mac:install` runs `clients/valise-mac/build.mjs --install`: builds
`Valise.app`, quits any running copy, copies the new bundle to
`/Applications/Valise.app`, and reopens it so `SMAppService` re-registers
`run.valise.app.watch` for the new signature. Homebrew's Node disables SEA;
use a nodejs.org binary or version manager (`fnm`, `nvm`) for `mac:build` and
`mac:install`.
