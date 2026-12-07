#!/usr/bin/env bash
# Verifies the Android dependency checksums in android/gradle/verification-metadata.xml and regenerates the release
# runtime lists with scripts/android-runtime-artifacts.sh.
#
# Run it after any change to the Android dependency graph: android/build.gradle, android/app/build.gradle,
# android/variables.gradle, a Capacitor plugin, or the Gradle wrapper. Dependabot's npm PRs that bump @capacitor/* change
# the Android dependencies too. Check new artifacts against publisher checksums or signatures before adding their
# SHA-256 pins to the XML. Run this script on the PR branch and commit the verified pins and runtime lists.
#
#   scripts/android-verification-metadata.sh
#
# Needs: JDK 21 or newer — CI builds on 27 (JAVA_HOME or on PATH), the Android SDK (android/local.properties or ANDROID_HOME), Docker, a network,
# and the web build + `cap sync android` already done (`pnpm build:prep && pnpm exec cap sync android`), as for any
# local Android build.
#
# Verify both the host and Linux artifact variants because some dependencies, such as aapt2, differ by platform.
# Each pass starts with an empty Gradle home and checks fresh downloads against the pinned hashes.
#
# What is covered is the task list below, the tasks CI runs (.github/workflows/test.yml and build.yml) plus `lint`.
# Robolectric SDK JARs are resolved by Gradle before testDebugUnitTest and are covered by dependency verification.

set -euo pipefail

if [ "${1:-}" = "--checksums" ]; then
    shift
    if [ "$#" -eq 0 ]; then
        printf 'Pass one or more Maven artifact URLs.\n' >&2
        exit 1
    fi
    for url in "$@"; do
        if [[ ! "$url" =~ ^https://(repo\.maven\.apache\.org/maven2|dl\.google\.com/dl/android/maven2)/[a-zA-Z0-9_+./-]+$ ]] ||
            [[ "${url#https://}" == *//* || "$url" == *'/../'* || "$url" == *'/./'* || "$url" == */ ]]; then
            printf 'Use an HTTPS artifact URL from Maven Central or Google Maven.\n' >&2
            exit 1
        fi
        downloads=$(mktemp -d)
        artifact=$downloads/artifact
        checksum=$downloads/checksum
        trap 'rm -f "$artifact" "$checksum"; rmdir "$downloads"' EXIT
        status=$(curl --disable --silent --show-error --fail --proto '=https' --output "$artifact" --write-out '%{http_code}' "$url")
        if [ "$status" != 200 ]; then
            printf 'HTTP %s while fetching %s\n' "$status" "$url" >&2
            exit 1
        fi
        status=$(curl --disable --silent --show-error --fail --proto '=https' --output "$checksum" --write-out '%{http_code}' "$url.sha1")
        # A successful read with this delimiter means the sidecar contains a NUL byte.
        if IFS= read -r -d '' publisher < "$checksum"; then
            publisher=''
        fi
        if [[ "$publisher" == *$'\n' ]]; then
            publisher=${publisher%$'\n'}
            publisher=${publisher%$'\r'}
        fi
        actual=$(shasum -a 1 "$artifact")
        if [ "$status" != 200 ] || [ "${#publisher}" -ne 40 ] ||
            [ "${actual%% *}" != "$(printf '%s' "$publisher" | tr '[:upper:]' '[:lower:]')" ]; then
            printf 'Could not verify the publisher checksum for %s\n' "$url" >&2
            exit 1
        fi
        actual=$(shasum -a 256 "$artifact")
        printf '%s\t%s\n' "$url" "${actual%% *}"
        rm -f "$artifact" "$checksum"
        rmdir "$downloads"
        trap - EXIT
    done
    exit 0
fi

TASKS=(testDebugUnitTest jacocoTestReport jacocoTestCoverageVerification assembleRelease lint)
# A tag, not a digest: the image only supplies a JDK and a shell; what is verified is the downloaded artifacts.
CONTAINER_IMAGE="eclipse-temurin:21-jdk"
# The hash of the Android SDK licence text AGP needs accepted before it downloads SDK packages.
LICENSE_HASH="24333f8a63b6825ea9c5514f83c2829b004d1fee"

# The pass inside the container. Gradle insists on writable project directories, so the repo is mounted read-write; the
# build directories are moved out of it (an init script) so the host's own build outputs are left alone. The tests run
# there only so that their dependencies are resolved: under amd64 emulation on an arm64 host they are slow enough for
# timing-sensitive ones (MockWebServer shutdown) to fail. The host pass must pass the unit tests.
in_container() {
    export ANDROID_HOME=/tmp/android-sdk
    mkdir -p "$HOME" "$ANDROID_HOME/licenses"
    printf '\n%s\n' "$LICENSE_HASH" > "$ANDROID_HOME/licenses/android-sdk-license"
    cat > /tmp/relocate-build.init.gradle <<'GRADLE'
allprojects {
    layout.buildDirectory.set(new File("/tmp/gradle-out/" + (path == ":" ? "root" : path.substring(1).replace(':', '_'))))
    tasks.withType(Test).configureEach { ignoreFailures = true }
}
GRADLE
    cd /work/android
    ./gradlew --no-daemon --console=plain --project-cache-dir /tmp/gradle-project-cache -I /tmp/relocate-build.init.gradle \
        --continue --dependency-verification strict --rerun-tasks "${TASKS[@]}"
}

repo=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
if [ ! -s "$repo/android/gradle/verification-metadata.xml" ]; then
    echo "Restore android/gradle/verification-metadata.xml before verifying dependencies." >&2
    exit 1
fi

if [ "${1:-}" = "--in-container" ]; then
    in_container
    exit 0
fi

echo "==> host pass ($(uname -s))"
(
    cd "$repo/android"
    export GRADLE_USER_HOME
    GRADLE_USER_HOME=$(mktemp -d)
    ./gradlew --no-daemon --console=plain --dependency-verification strict --rerun-tasks "${TASKS[@]}"
)

# amd64 even on an arm64 host: Google's Linux aapt2 is x86-64 only, so an arm64 container cannot run assembleRelease.
echo "==> linux/amd64 pass ($CONTAINER_IMAGE)"
mounts=(-v "$repo:/work")
# local.properties names the host's SDK; the container has its own.
if [ -f "$repo/android/local.properties" ]; then mounts+=(-v /dev/null:/work/android/local.properties:ro); fi
docker run --rm --platform linux/amd64 --user "$(id -u):$(id -g)" \
    -e HOME=/tmp/home -e GRADLE_USER_HOME=/tmp/gradle-home \
    "${mounts[@]}" "$CONTAINER_IMAGE" \
    bash /work/scripts/android-verification-metadata.sh --in-container

# Regenerate the lists after both sets of dependencies pass verification.
"$repo/scripts/android-runtime-artifacts.sh"
