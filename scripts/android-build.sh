#!/usr/bin/env bash
# Build the FinatriX Android app from the current web source.
#
#   scripts/android-build.sh debug                 # installable APK for testing
#   scripts/android-build.sh release 2 1.0.1       # signed AAB for Play (versionCode, versionName)
#   scripts/android-build.sh wear-debug            # the Wear OS app: unit tests + installable APK
#   scripts/android-build.sh wear-release 1 2.1.0  # signed Wear OS AAB (watch build number, versionName)
#
# Always rebuilds the web bundle first: the app ships the bundle inside the
# APK, so an Android build from a stale dist/ would silently ship old code.
# See docs/ANDROID.md.
set -euo pipefail

MODE="${1:-debug}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

# Capacitor 8 / AGP 8.13 need JDK 21. Use JAVA_HOME if it already is 21,
# otherwise the Homebrew or Android Studio copy.
java_major() { "$1/bin/java" -version 2>&1 | awk -F'"' '/version/ {split($2, v, "."); print v[1]}'; }
if [[ -z "${JAVA_HOME:-}" || "$(java_major "$JAVA_HOME" 2>/dev/null)" != "21" ]]; then
  for candidate in \
    /opt/homebrew/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
    /usr/local/opt/openjdk@21/libexec/openjdk.jdk/Contents/Home \
    "/Applications/Android Studio.app/Contents/jbr/Contents/Home"; do
    if [[ -x "$candidate/bin/java" && "$(java_major "$candidate")" == "21" ]]; then
      export JAVA_HOME="$candidate"; break
    fi
  done
fi
if [[ "$(java_major "${JAVA_HOME:-/nonexistent}" 2>/dev/null)" != "21" ]]; then
  echo "JDK 21 not found. Install it with:  brew install openjdk@21" >&2
  exit 1
fi

# The watch app has no web layer. Gradle still reads the whole project, so a
# fresh checkout has to be synced once before it can be built.
case "$MODE" in
  wear-*) [[ -f android/capacitor-cordova-android-plugins/cordova.variables.gradle ]] || SYNC=1 ;;
  *) SYNC=1 ;;
esac
if [[ -n "${SYNC:-}" ]]; then
  npm run build
  npx cap sync android
fi

cd android
case "$MODE" in
  debug)
    ./gradlew :app:assembleDebug
    echo
    echo "APK: android/app/build/outputs/apk/debug/app-debug.apk"
    echo "Install on a connected device/emulator:  adb install -r android/app/build/outputs/apk/debug/app-debug.apk"
    ;;
  release)
    VERSION_CODE="${2:?release needs a versionCode, e.g. scripts/android-build.sh release 2 1.0.1}"
    VERSION_NAME="${3:?release needs a versionName, e.g. 1.0.1}"
    if [[ ! -f keystore.properties ]]; then
      echo "android/keystore.properties is missing — run scripts/android-keystore.sh first." >&2
      exit 1
    fi
    ./gradlew :app:bundleRelease -PfxVersionCode="$VERSION_CODE" -PfxVersionName="$VERSION_NAME"
    echo
    echo "AAB: android/app/build/outputs/bundle/release/app-release.aab  (v$VERSION_NAME, code $VERSION_CODE)"
    echo "Upload it in Play Console → Test and release → (track) → Create new release."
    ;;
  wear-debug)
    ./gradlew :wear:testDebugUnitTest :wear:assembleDebug
    echo
    echo "APK: android/wear/build/outputs/apk/debug/wear-debug.apk"
    echo "Install on a watch or Wear emulator:  adb -s <watch> install -r android/wear/build/outputs/apk/debug/wear-debug.apk"
    ;;
  wear-release)
    WEAR_BUILD="${2:?wear-release needs the watch build number, e.g. scripts/android-build.sh wear-release 1 2.1.0}"
    VERSION_NAME="${3:?wear-release needs a versionName, e.g. 2.1.0}"
    if [[ ! -f keystore.properties ]]; then
      echo "android/keystore.properties is missing — run scripts/android-keystore.sh first." >&2
      exit 1
    fi
    ./gradlew :wear:bundleRelease -PfxWearBuild="$WEAR_BUILD" -PfxVersionName="$VERSION_NAME"
    echo
    echo "AAB: android/wear/build/outputs/bundle/release/wear-release.aab  (v$VERSION_NAME, code $((1000000 + WEAR_BUILD)))"
    echo "Upload it to a Wear OS track in Play Console (docs/WATCH.md)."
    ;;
  *)
    echo "Usage: scripts/android-build.sh debug | release <versionCode> <versionName> | wear-debug | wear-release <build> <versionName>" >&2
    exit 1
    ;;
esac
