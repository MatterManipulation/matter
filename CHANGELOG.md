# Changelog

Notable changes, newest first.

## Unreleased

Matter's first public Alpha. Changes are recorded here from this release on.

- A Claude that is signed in is no longer offered Sign in when it reports no e-mail.
- The Release workflow can build a signed Android APK for the download page.
- The Release workflow builds and signs Matter's Android app for testers and Google Play when `ANDROID_RELEASE` is `on`, and fails when the APK's certificate isn't the one in `ANDROID_CERT_SHA256`. The download page offers the APK only from a release published with **Offer the Android APK on the site's download page** ticked, saying the app opens the Matter on your computer and needs it and Tailscale. The app targets Android 16 (API level 36).
- Add an opt-in TestFlight upload to the iPhone release workflow.
