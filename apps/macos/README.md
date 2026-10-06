# Supadrive for macOS

The native macOS side of Supadrive:

- `Extension/`: the FSKit file system extension. It serves `/Volumes/<space-name>`, reports
  real file sizes with 0 bytes allocated, and answers reads from the range cache or object storage.
- `App/`: the host app, the Finder Sync extension (pin badges, copy link), and the Xcode
  project that builds them.

Release packaging and the debug build both use this code:

```sh
scripts/build_supadrive_macos_debug_app.sh
scripts/check_fskit_sdk.sh
```

`check_fskit_sdk.sh` typechecks the extension against the installed Xcode SDK and runs in CI.
