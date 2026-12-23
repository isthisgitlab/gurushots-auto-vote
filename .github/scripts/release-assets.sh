#!/usr/bin/env bash
set -euo pipefail

inventory='release-inventory.json'
mac_notice='> macOS downloads are pending. <!-- macos-pending -->'
attest_notice='> Build attestations are pending. <!-- attestation-pending -->'

fail() {
    printf '::error::%s\n' "$*" >&2
    exit 1
}

digest_file() {
    sha256sum -- "$1" | cut -d ' ' -f 1
}

release_api() {
    gh api "repos/$GITHUB_REPOSITORY/releases/$1" "${@:2}"
}

find_release() {
    local result
    if result=$(gh release view "$TAG" --repo "$GITHUB_REPOSITORY" \
            --json databaseId,isDraft,targetCommitish 2>&1); then
        printf '%s\n' "$result"
    elif [[ "$result" == 'release not found' ]]; then
        printf 'null\n'
    else
        fail "$result"
    fi
}

is_subject() {
    case "$1" in
        *.dmg|*.app.zip|*.AppImage|*.exe|*.apk|gurucli-*|remote-page-v*.zip) return 0 ;;
        *) return 1 ;;
    esac
}

inventory_entries() {
    local pattern file name
    local subject
    while IFS= read -r pattern; do
        [[ -n "$pattern" && "$pattern" != "$inventory" ]] || continue
        while IFS= read -r file; do
            [[ -f "$file" && -s "$file" ]] || fail "Missing release file: $file"
            name=${file##*/}
            [[ "$name" =~ ^[A-Za-z0-9._-]+$ && "$name" != -* ]] || fail "Invalid release filename: $name"
            subject=false
            if is_subject "$name"; then subject=true; fi
            printf '%s\t%s\t%s\n' "$name" "$(digest_file "$file")" "$subject"
        done < <(compgen -G "$pattern")
    done <<< "$RELEASE_FILES"
}

mac_names() {
    printf '%s\n' "GuruShotsAutoVote-${TAG}-arm64.dmg" "GuruShotsAutoVote-${TAG}-arm64.app.zip" \
        "GuruShotsAutoVote-${TAG}-arm64-lite.dmg" "GuruShotsAutoVote-${TAG}-arm64-lite.app.zip" \
        "gurucli-${TAG}-mac" "gurucli-${TAG}-mac-lite" latest-mac.yml lite-mac.yml
}

write_inventory() {
    local app="GuruShotsAutoVote-$TAG" cli="gurucli-$TAG" remote name
    local required=(
        "$app-x64.exe" "$app-x64-lite.exe"
        "$app-x86_64.AppImage" "$app-x86_64-lite.AppImage"
        "$app-arm64.AppImage" "$app-arm64-lite.AppImage"
        latest-linux.yml lite-linux.yml latest-linux-arm64.yml lite-linux-arm64.yml
        "$cli-linux" "$cli-linux-lite" "$cli-linux-arm" "$cli-linux-arm-lite"
        "$app.apk" "$app-lite.apk" THIRD_PARTY_NOTICES.txt
    )
    inventory_entries | LC_ALL=C sort | jq -Rn --arg source "$GITHUB_SHA" --arg run "$GITHUB_RUN_ID" '
        {source: $source, run: $run,
         assets: [inputs | split("\t") | {name: .[0], sha256: .[1], subject: (.[2] == "true")}]}
    ' > "$inventory"
    if [[ "$MAC_PENDING" == false ]]; then
        while IFS= read -r name; do required+=("$name"); done < <(mac_names)
    fi
    remote=$(jq -er '[.assets[].name | select(test("^remote-page-v[0-9]+\\.zip$"))] | if length == 1 then .[0] else error("Expected one remote page ZIP") end' "$inventory")
    required+=("$remote" "$remote.sha256")
    if jq -e '[.assets[] | select(.name == "bookmarklet-archive.json")] | length == 1' "$inventory" >/dev/null; then
        required+=(bookmarklet-model.tar.gz)
    fi
    for name in "${required[@]}"; do
        jq -e --arg name "$name" '[.assets[] | select(.name == $name)] | length == 1' "$inventory" >/dev/null \
            || fail "Expected one release file named $name."
    done
    jq -e '.assets | group_by(.name) | all(length == 1)' "$inventory" >/dev/null \
        || fail 'Release filenames must be unique.'
    printf 'sha=%s\n' "$(digest_file "$inventory")" >> "$GITHUB_OUTPUT"
}

verify_remote_assets() {
    local release=$1 expected=$2
    jq -e --argjson expected "$expected" '
        .assets as $remote | all($expected[]; . as $file |
          any($remote[]; .name == $file.name and .state == "uploaded" and .digest == ("sha256:" + $file.sha256)))
    ' <<< "$release" >/dev/null || fail 'The published files do not match the release inventory.'
}

prepare_draft() {
    local release
    release=$(find_release)
    if [[ "$release" == null ]]; then
        return
    fi
    jq -e --arg commit "$BUMP_SHA" '.isDraft and .targetCommitish == $commit' <<< "$release" >/dev/null \
        || fail 'The existing release is not a draft for this build.'
    local id asset snapshot
    id=$(jq -r '.databaseId' <<< "$release")
    snapshot=$(release_api "$id")
    # A draft can keep matching uploads while replacing incomplete uploads.
    while IFS= read -r asset; do
        gh api "repos/$GITHUB_REPOSITORY/releases/assets/$asset" --method DELETE
    done < <(jq -r --slurpfile inventory "$inventory" --arg sha "$(digest_file "$inventory")" '
        ($inventory[0].assets + [{name: "release-inventory.json", sha256: $sha}]) as $expected |
        .assets[] | . as $asset |
        select(any($expected[]; .name == $asset.name and
          ($asset.state != "uploaded" or $asset.digest != ("sha256:" + .sha256)))) | .id
    ' <<< "$snapshot")
}

publish_draft() {
    local release expected
    release=$(release_api "$RELEASE_ID")
    jq -e --arg tag "$TAG" --arg commit "$BUMP_SHA" '.draft and .tag_name == $tag and .target_commitish == $commit' \
        <<< "$release" >/dev/null || fail 'The release draft changed before publication.'
    expected=$(jq -c --arg sha "$(digest_file "$inventory")" \
        '.assets + [{name: "release-inventory.json", sha256: $sha}]' "$inventory")
    verify_remote_assets "$release" "$expected"
    release_api "$RELEASE_ID" --method PATCH -F draft=false -F prerelease="$RELEASE_PRERELEASE" \
        -f make_latest="$RELEASE_LATEST" --jq .html_url
    if [[ "$MAC_PENDING" == true || "$ATTEST_PENDING" == true ]]; then
        if [[ "$MAC_PENDING" == true ]]; then printf '%s\n' "$mac_notice"; fi
        if [[ "$ATTEST_PENDING" == true ]]; then printf '%s\n' "$attest_notice"; fi
        printf '\nComplete this release with %sgh workflow run build.yml --ref master -f tag=%s%s.\n' '`' "$TAG" '`'
    fi >> "$GITHUB_STEP_SUMMARY"
}

read_repair_state() {
    [[ "$GITHUB_REF" == refs/heads/master ]] || fail 'Start release completion from master.'
    [[ "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-beta\.[0-9]+)?$ ]] || fail 'Enter a release tag, such as v1.2.3.'
    local ref commit
    repair_release=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/$TAG")
    repair_id=$(jq -er --arg tag "$TAG" '
        select(.tag_name == $tag and (.draft | not) and .prerelease and (.immutable | not)) | .id
    ' <<< "$repair_release") || fail 'Choose a published, mutable prerelease.'
    repair_mac=$(jq --arg notice "$mac_notice" '.body | split("\n") | index($notice) != null' <<< "$repair_release")
    repair_attest=$(jq --arg notice "$attest_notice" '.body | split("\n") | index($notice) != null' <<< "$repair_release")
    [[ "$repair_mac" == true || "$repair_attest" == true ]] || fail 'This release has no pending build or attestation.'
    ref=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$TAG")
    repair_commit=$(jq -er '.object | select(.type == "commit") | .sha | select(test("^[a-f0-9]{40}$"))' <<< "$ref")
    jq -e --arg sha "$repair_commit" '.target_commitish == $sha' <<< "$repair_release" >/dev/null \
        || fail 'The release tag does not point to its version bump.'
    commit=$(gh api "repos/$GITHUB_REPOSITORY/commits/$repair_commit")
    repair_source=$(jq -er '.parents | select(length == 1) | .[0].sha | select(test("^[a-f0-9]{40}$"))' <<< "$commit")
    repair_digest=$(jq -er '.commit.message | capture("(^|\\n)Release inventory SHA-256: (?<sha>[a-f0-9]{64})\\n").sha' <<< "$commit")
    repair_attempt=$(jq -er '.commit.message | capture("(^|\\n)Release build run attempt: (?<attempt>[0-9]+)($|\\n)").attempt' <<< "$commit")
}

prepare_repair() {
    read_repair_state
    {
        printf 'release-id=%s\n' "$repair_id"
        printf 'commit=%s\n' "$repair_commit"
        printf 'mac-pending=%s\n' "$repair_mac"
        printf 'attestation-pending=%s\n' "$repair_attest"
    } >> "$GITHUB_OUTPUT"
}

check_repair_inputs() {
    read_repair_state
    [[ "$repair_id" == "$RELEASE_ID" && "$repair_commit" == "$BUMP_SHA" \
        && "$repair_mac" == "$MAC_PENDING" && "$repair_attest" == "$ATTEST_PENDING" ]] \
        || fail 'The release changed. Start completion again.'
    local name
    gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --pattern "$inventory"
    [[ "$(digest_file "$inventory")" == "$repair_digest" ]] || fail 'The release inventory checksum does not match the tag.'
    jq -e --arg source "$repair_source" '
        .source == $source and (.run | test("^[0-9]+$")) and
        (.assets | length > 0) and
        all(.assets[]; (.name | test("^[A-Za-z0-9][A-Za-z0-9._-]+$")) and
                       (.sha256 | test("^[a-f0-9]{64}$")) and (.subject | type == "boolean"))
    ' "$inventory" >/dev/null || fail 'The release inventory is invalid.'
    verify_remote_assets "$repair_release" "$(jq -c .assets "$inventory")"
    if [[ "$MAC_PENDING" == true ]]; then
        while IFS= read -r name; do
            jq -e --arg name "$name" 'all(.assets[]; .name != $name)' "$inventory" >/dev/null \
                || fail "The original release inventory already includes $name."
        done < <(mac_names)
    fi
}

write_predicate() {
    local prefix=$1 workflow_ref=$2 source_ref=$3 commit=$4 run=$5 attempt=$6
    jq -n --arg repo "$GITHUB_SERVER_URL/$GITHUB_REPOSITORY" --arg workflow "$workflow_ref" \
        --arg ref "$source_ref" --arg commit "$commit" --arg run "$run" --arg attempt "$attempt" '
        {buildDefinition: {
          buildType: "https://actions.github.io/buildtypes/workflow/v1",
          externalParameters: {workflow: {path: ".github/workflows/build.yml", ref: $workflow, repository: $repo}},
          resolvedDependencies: [{uri: ("git+" + $repo + "@" + $ref), digest: {gitCommit: $commit}}]
        }, runDetails: {
          builder: {id: "https://github.com/actions/runner/github-hosted"},
          metadata: {invocationId: ($repo + "/actions/runs/" + $run + "/attempts/" + $attempt)}
        }}
    ' > "$prefix-predicate.json"
}

collect_repair_mac() {
    local name match
    mkdir mac-release
    while IFS= read -r name; do
        local matches=()
        while IFS= read -r match; do matches+=("$match"); done < <(find mac-artifact -type f -name "$name")
        [[ ${#matches[@]} == 1 && -s "${matches[0]}" ]] || fail "Expected one macOS release file named $name."
        mv -- "${matches[0]}" "mac-release/$name"
    done < <(mac_names)
}

mac_inventory() {
    local name
    while IFS= read -r name; do
        printf '%s\t%s\n' "$name" "$(digest_file "mac-release/$name")"
    done < <(mac_names) | jq -Rnc '[inputs | split("\t") | {name: .[0], sha256: .[1]}]'
}

prepare_repair_attestations() {
    check_repair_inputs
    local name expected source_ref run
    if [[ "$ATTEST_PENDING" == true ]]; then
        local patterns=()
        while IFS= read -r name; do patterns+=('--pattern' "$name"); done \
            < <(jq -r '.assets[] | select(.subject) | .name' "$inventory")
        [[ ${#patterns[@]} -gt 0 ]] || fail 'The release inventory has no attestation subjects.'
        gh release download "$TAG" --repo "$GITHUB_REPOSITORY" --dir original-release "${patterns[@]}"
        while IFS=$'\t' read -r name expected; do
            [[ "$(digest_file "original-release/$name")" == "$expected" ]] || fail "Checksum mismatch for $name."
            printf '%s  %s\n' "$expected" "$name"
        done < <(jq -r '.assets[] | select(.subject) | [.name, .sha256] | @tsv' "$inventory") > original-checksums.txt
        source_ref=refs/heads/master
        if [[ "$TAG" == *-beta.* ]]; then source_ref=refs/heads/develop; fi
        run=$(jq -r .run "$inventory")
        write_predicate original "$source_ref" "$source_ref" "$repair_source" "$run" "$repair_attempt"
    fi
    if [[ "$MAC_PENDING" == true ]]; then
        collect_repair_mac
        while IFS= read -r name; do
            if is_subject "$name"; then printf '%s  %s\n' "$(digest_file "mac-release/$name")" "$name"; fi
        done < <(mac_names) > mac-checksums.txt
        write_predicate mac "$GITHUB_REF" "refs/tags/$TAG" "$repair_commit" "$GITHUB_RUN_ID" "$GITHUB_RUN_ATTEMPT"
    fi
}

verify_repair_attestations() {
    local name expected commit invocation predicate
    predicate="$1-predicate.json"
    commit=$(jq -r '.buildDefinition.resolvedDependencies[0].digest.gitCommit' "$predicate")
    invocation=$(jq -r '.runDetails.metadata.invocationId' "$predicate")
    while read -r expected name; do
        [[ "$(digest_file "$1-release/$name")" == "$expected" ]] || fail "Checksum mismatch for $name."
        gh attestation verify "$1-release/$name" --bundle "$2" --repo "$GITHUB_REPOSITORY" \
            --signer-workflow "$GITHUB_REPOSITORY/.github/workflows/build.yml" --source-ref refs/heads/master \
            --source-digest "$GITHUB_SHA" --format json |
            jq -e --arg sha "$commit" --arg invocation "$invocation" '
                any(.[].verificationResult.statement.predicate;
                  .buildDefinition.resolvedDependencies[0].digest.gitCommit == $sha and
                  .runDetails.metadata.invocationId == $invocation)
            ' >/dev/null || fail "Could not verify the build attestation for $name."
    done < "$1-checksums.txt"
}

complete_release() {
    check_repair_inputs
    local expected name sha asset body prerelease=false latest=false title current
    if [[ "$ATTEST_PENDING" == true && "$ATTEST_SIGNATURE" != "$repair_digest" ]]; then
        fail 'The attestation does not cover the original release inventory.'
    fi
    if [[ "$MAC_PENDING" == true ]]; then
        collect_repair_mac
        expected=$(mac_inventory)
        # Compare with the exact files the isolated job signed and checked.
        [[ "$(printf '%s\n' "$expected" | sha256sum | cut -d ' ' -f 1)" == "$MAC_SIGNATURE" ]] \
            || fail 'The macOS files differ from the attested artifact.'
        while IFS=$'\t' read -r name sha; do
            if jq -e --arg name "$name" --arg sha "sha256:$sha" '
                any(.assets[]; .name == $name and .state == "uploaded" and .digest == $sha)
            ' <<< "$repair_release" >/dev/null; then continue; fi
            asset=$(jq -r --arg name "$name" '.assets[] | select(.name == $name) | .id' <<< "$repair_release")
            if [[ -n "$asset" ]]; then gh api "repos/$GITHUB_REPOSITORY/releases/assets/$asset" --method DELETE; fi
            gh release upload "$TAG" "mac-release/$name" --repo "$GITHUB_REPOSITORY"
        done < <(jq -r '.[] | [.name, .sha256] | @tsv' <<< "$expected")
        verify_remote_assets "$(release_api "$RELEASE_ID")" "$expected"
    fi

    body=$(jq -r --arg mac "$mac_notice" --arg attest "$attest_notice" '
        .body | split("\n") | map(select(. != $mac and . != $attest)) | join("\n")
    ' <<< "$repair_release")
    title="Release $TAG"
    if [[ "$TAG" == *-beta.* ]]; then
        prerelease=true
        title=$(jq -r .name <<< "$repair_release")
    else
        current=$(gh api "repos/$GITHUB_REPOSITORY/releases/latest" --jq .tag_name)
        if [[ "$(printf '%s\n' "$current" "$TAG" | LC_ALL=C sort -V | tail -n 1)" == "$TAG" ]]; then latest=true; fi
    fi
    release_api "$RELEASE_ID" --method PATCH -f body="$body" -f name="$title" \
        -F prerelease="$prerelease" -f make_latest="$latest" --jq .html_url
}

case "$1" in
    existing)
        jq -r '"published=\(. != null and (.isDraft | not))"' <<< "$(find_release)" >> "$GITHUB_OUTPUT"
        ;;
    inventory) write_inventory ;;
    prepare-draft) prepare_draft ;;
    publish-draft) publish_draft ;;
    prepare-repair) prepare_repair ;;
    prepare-repair-attestations) prepare_repair_attestations ;;
    verify-repair-attestations)
        verify_repair_attestations "$2" "$3"
        if [[ "$2" == original ]]; then
            printf 'inventory-sha=%s\n' "$(digest_file "$inventory")" >> "$GITHUB_OUTPUT"
        else
            printf 'mac-sha=%s\n' "$(mac_inventory | sha256sum | cut -d ' ' -f 1)" >> "$GITHUB_OUTPUT"
        fi
        ;;
    complete-release) complete_release ;;
    *) fail "Unknown release operation: $1" ;;
esac
