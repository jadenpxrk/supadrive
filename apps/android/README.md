# Supadrive for Android

Sign in, browse Spaces, upload files, and open them. Very early: expect crashes and missing
features, and don't use it for real files.

Java 17, Android Views, minSdk 26.

## Run on a device

Turn on USB debugging (Android 8.0 or later), then:

```sh
gradle -p apps/android :app:assembleDebug
adb install -r apps/android/app/build/outputs/apk/debug/app-debug.apk
```

## Checks

```sh
gradle -p apps/android :app:testDebugUnitTest :app:assembleDebug
```
