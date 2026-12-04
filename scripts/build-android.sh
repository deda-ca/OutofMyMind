#!/usr/bin/env bash
# Builds Jarvis for Android (apps/android), signed with the release key, and puts it where the server serves it from
# (docs/android.md, Building and running; docs/devices.md, The APK):
#
#   scripts/build-android.sh <dataDir>
#
# Reads the key from <dataDir>/system/secrets/android-release.jks and its password from ANDROID_KEYSTORE_PASSWORD in
# <dataDir>/.env (alias jarvis), builds the release APK, checks its signature, and writes
# <dataDir>/system/android/jarvis.apk with jarvis.json ({ "version", "versionCode" }) beside it.
# Exits 3, changing nothing, when the Android SDK isn't installed.
set -euo pipefail

fail() {
    echo -e "\033[31m$1\033[0m" >&2
    exit "${2:-1}"
}

[ $# -eq 1 ] || fail "Usage: scripts/build-android.sh <dataDir>" 2
data="$(cd "$1" 2>/dev/null && pwd)" || fail "No data folder at $1."
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
key="$data/system/secrets/android-release.jks"
env_file="$data/.env"

export ANDROID_HOME="${ANDROID_HOME:-/usr/lib/android-sdk}"
[ -d "$ANDROID_HOME/platforms" ] || fail "No Android SDK at $ANDROID_HOME (set ANDROID_HOME): see docs/android.md, One-time setup." 3
build_tools="$(ls -d "$ANDROID_HOME"/build-tools/*/ 2>/dev/null | sort -V | tail -n 1)"
[ -n "$build_tools" ] || fail "No build tools in $ANDROID_HOME/build-tools." 3

[ -f "$key" ] || fail "No release key at $key."
[ -f "$env_file" ] || fail "No $env_file."
# The password, never printed: the value after ANDROID_KEYSTORE_PASSWORD=, without quotes around it.
password="$(sed -n 's/^[[:space:]]*\(export[[:space:]]\{1,\}\)\{0,1\}ANDROID_KEYSTORE_PASSWORD[[:space:]]*=[[:space:]]*//p' "$env_file" | tail -n 1 | sed 's/[[:space:]]*$//')"
password="${password%\"}"; password="${password#\"}"; password="${password%\'}"; password="${password#\'}"
[ -n "$password" ] || fail "No ANDROID_KEYSTORE_PASSWORD in $env_file."

echo "Building the release APK…"
# No daemon: the password isn't left in a Gradle process after the build.
(cd "$repo/apps/android" && ANDROID_KEYSTORE="$key" ANDROID_KEYSTORE_PASSWORD="$password" ./gradlew --no-daemon --console=plain -q assembleRelease)
unset password

apk="$repo/apps/android/app/build/outputs/apk/release/app-release.apk"
[ -f "$apk" ] || fail "The build made no APK at $apk."
verified="$("$build_tools/apksigner" verify "$apk" 2>&1)" || fail "The APK's signature doesn't verify: $verified"

badging="$("$build_tools/aapt2" dump badging "$apk" | head -n 1)"
version="$(sed -n "s/.*versionName='\([^']*\)'.*/\1/p" <<<"$badging")"
version_code="$(sed -n "s/.*versionCode='\([0-9]*\)'.*/\1/p" <<<"$badging")"
[ -n "$version" ] && [ -n "$version_code" ] || fail "Couldn't read the APK's version."

out="$data/system/android"
mkdir -p "$out"
# Copied, then moved into place, so the server never serves half a file.
cp "$apk" "$out/jarvis.apk.tmp"
mv "$out/jarvis.apk.tmp" "$out/jarvis.apk"
printf '{ "version": "%s", "versionCode": %s }\n' "$version" "$version_code" >"$out/jarvis.json.tmp"
mv "$out/jarvis.json.tmp" "$out/jarvis.json"
echo -e "\033[32mJarvis for Android $version ($version_code), $(du -h "$out/jarvis.apk" | cut -f1), in $out.\033[0m"
