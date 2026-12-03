# Changelog

Notable changes, newest first.

## Unreleased

Matter's first public Alpha. Changes are recorded here from this release on.

- A Claude that is signed in is no longer offered Sign in when it reports no e-mail.
- The Release workflow builds, tests and signs Matter's Android app while `ANDROID_RELEASE` is `on`, and fails when the APK's certificate isn't the one in `ANDROID_CERT_SHA256`. A release published with **Offer the Android APK on the site's download page** ticked puts the APK on the download page. The app targets Android 16 (API level 36).
- The Release workflow uploads the iPhone app to TestFlight when `IOS_RELEASE` is `on` and **TestFlight** is ticked.
