# Jarvis for Android

The shell of [Jarvis for Android](../../docs/android.md): press to talk, with the screen off, through a Bluetooth headset, with Jarvis's notifications and alarms. The screen is the page `/android` from Jarvis, in a WebView; this app is the part that keeps running. Kotlin, Android 10+ (API 29), built against API 36, 64-bit ARM, package `dev.jarvis.phone`. Libraries: OkHttp and AndroidX WebKit.

| File                                        | What                                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Protocol.kt`                               | **Every message** on the listen socket, sent and read, and the paths and audio rates: the one place to bring in line with the server                                                 |
| `JarvisService.kt`                          | The foreground service (microphone + mediaPlayback) and its notification with Wake / Sleep; awake and asleep; the socket's messages to the player, the screens and the alerts        |
| `Link.kt`, `Backoff.kt`                     | The socket: the device token in the protocol list, open all the time, a ping every 25 s, reconnecting (1, 2, 5, then every 30 s, and on a network change), audio kept while it opens |
| `Microphone.kt`                             | 16 kHz mono 16-bit, `VOICE_COMMUNICATION`, 100 ms a message, a Bluetooth headset's microphone when connected                                                                         |
| `Calls.kt`                                  | A phone call ringing or under way: Jarvis sleeps                                                                                                                                     |
| `Player.kt`, `Chime.kt`                     | The reply's 24 kHz PCM on an `AudioTrack` (pause, resume, stop, its state to the server); the chimes and the link's tones, made in code                                              |
| `Buttons.kt`, `DoublePress.kt`              | The headset's button (`MediaSession`): a double press wakes or sleeps, a single press stops Jarvis speaking or an alarm, or is passed on                                             |
| `VoiceCommandActivity.kt`                   | The headset's assistant gesture (`ACTION_VOICE_COMMAND`): wakes Jarvis                                                                                                               |
| `Alerts.kt`, `AlarmBook.kt`, `Ringer.kt`    | Notifications (reminders with ✓ Got it; timers and alarms ringing), exact alarms set ahead, each alarm ringing once                                                                  |
| `AlarmActivity.kt`, `AlertReceiver.kt`      | The ringing alarm over the lock screen (⏹ Stop, 💤 Snooze); alarms going off and the notifications' buttons                                                                          |
| `BootReceiver.kt`                           | After a reboot: the alarms set again, and "Tap to start Jarvis"                                                                                                                      |
| `MainActivity.kt`, `Bridge.kt`, `Status.kt` | The screen: pairing, the page in a WebView and its bridge, or the native screen when the page can't load; `Status` is what the shell knows, for both                                 |
| `Pairing.kt`, `Settings.kt`                 | `jarvis://pair?host=…&code=…` exchanged for the device token; the host and the token (encrypted with the Android Keystore)                                                           |
| `Permissions.kt`                            | What is asked after pairing, each once, each explained                                                                                                                               |
| `Updater.kt`, `Versions.kt`                 | Update from Jarvis (`PackageInstaller`); the versionCode from the version                                                                                                            |

The log is under the tag `Jarvis` (`adb logcat -s Jarvis`), every headset key event included.

## Build

One-time setup of the computer (JDK, Android SDK): [docs/android.md](../../docs/android.md#one-time-setup-of-the-computer-ubuntu-2604).

```bash
scripts/build-android.sh .data      # from the root: the signed release, into .data/system/android/ (jarvis.apk, jarvis.json)
cd apps/android
./gradlew assembleDebug             # a debug build, no key needed → app/build/outputs/apk/debug/app-debug.apk
./gradlew test                      # the unit tests (or npm run test:android from the root)
ANDROID_KEYSTORE=… ANDROID_KEYSTORE_PASSWORD=… ./gradlew assembleRelease   # signed by hand → app/build/outputs/apk/release/app-release.apk
```

A release build without the key fails and says so: an APK signed otherwise couldn't update the one on the phone. The version is Jarvis's (the root `package.json`); the versionCode is `major * 1 000 000 + minor * 1 000 + patch` (2.1.0 → 2001000), or `-PversionCode=<n>`.

## Install

```bash
adb uninstall dev.jarvis.phone                      # once: v1's app was signed with another key
adb install -r app/build/outputs/apk/release/app-release.apk
adb shell am start -n dev.jarvis.phone/.MainActivity
```

From then on, **Update** in the app installs a newer one from Jarvis. Pair it from AI → Devices → Add an Android phone: the phone's camera opens the pairing link in the app.
