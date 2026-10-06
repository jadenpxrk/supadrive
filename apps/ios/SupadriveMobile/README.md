# Supadrive for iOS and iPadOS

Sign in, browse Spaces, upload files, and stream video and audio. Early and not ready for
real use. The session is stored in the Keychain.

## Run on a device

1. Open `SupadriveMobile.xcodeproj` and set your development team.
2. Register `app.supadrive.mobile` with Keychain Sharing group `app.supadrive.mobile.shared`.
   If that ID is taken, change it in `project.yml`, `App/SupadriveMobile.entitlements`, and
   `Core/Models.swift`, then run `xcodegen generate`.
3. Run it and sign in with the code sent to your email.

## Checks

```sh
cd apps/ios/SupadriveMobile
swift test
xcodegen generate
xcodebuild -project SupadriveMobile.xcodeproj -scheme SupadriveMobile -sdk iphonesimulator -configuration Debug CODE_SIGNING_ALLOWED=NO build
```
