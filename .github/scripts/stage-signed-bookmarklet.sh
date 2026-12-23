#!/usr/bin/env bash
set -euo pipefail
[[ "$FIRST_SIGNED_TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]]
[[ -n "$BOOKMARKLET_PUBLIC_KEY" ]]
verify_release() {
    local prefix=$1 tag=$2 commit=$3 dir="$RUNNER_TEMP/$1" inventory_sha actual source digest
    mkdir -p "$dir"
    gh release download "$tag" --repo "$REPO" --dir "$dir" --pattern 'bookmarklet-archive.json' --pattern 'bookmarklet-manifest.json' --pattern 'release-inventory.json'
    inventory_sha=$(git -C master-history show -s --format=%B "$commit" | sed -n 's/^Release inventory SHA-256: \([0-9a-f]\{64\}\)$/\1/p')
    [[ "$inventory_sha" =~ ^[0-9a-f]{64}$ ]]
    actual=$(sha256sum "$dir/release-inventory.json" | cut -d ' ' -f1)
    [[ "$actual" == "$inventory_sha" ]]
    source=$(git -C master-history rev-parse "$commit^")
    [[ "$(jq -er .source "$dir/release-inventory.json")" == "$source" ]]
    digest=$(jq -er '[.assets[] | select(.name == "bookmarklet-archive.json") | .sha256] | if length == 1 then .[0] else error("Expected one bookmarklet archive") end' "$dir/release-inventory.json")
    local model_digest
    model_digest=$(jq -r '[.assets[] | select(.name == "bookmarklet-model.tar.gz") | .sha256] | if length == 0 then "" elif length == 1 then .[0] else error("Expected one model archive") end' "$dir/release-inventory.json")
    if [[ -n "$model_digest" ]]; then
        [[ "$model_digest" =~ ^[0-9a-f]{64}$ ]]
        gh release download "$tag" --repo "$REPO" --dir "$dir" --pattern 'bookmarklet-model.tar.gz'
        [[ "$(sha256sum "$dir/bookmarklet-model.tar.gz" | cut -d ' ' -f1)" == "$model_digest" ]]
    fi
    export "${prefix}_ARCHIVE=$dir/bookmarklet-archive.json"
    export "${prefix}_MANIFEST=$dir/bookmarklet-manifest.json"
    export "${prefix}_ARCHIVE_SHA256=$digest"
    export "${prefix}_TAG=$tag" "${prefix}_COMMIT=$commit" "${prefix}_SOURCE=$source"
}
verify_release CURRENT "$CURRENT_TAG" "$CURRENT_COMMIT"
if [[ "$CURRENT_TAG" != "$FIRST_SIGNED_TAG" ]]; then
    selected=$(bash .github/scripts/select-pages-release.sh "$RUNNER_TEMP/master-releases.json" master-history previous "$CURRENT_TAG")
    IFS=$'\t' read -r previous_tag previous_commit <<< "$selected"
    [[ -n "$previous_tag" && -n "$previous_commit" ]]
    verify_release PREVIOUS "$previous_tag" "$previous_commit"
fi
node --import tsx scripts/bookmarklet-release.ts stage
for prefix in CURRENT PREVIOUS; do
    archive="$RUNNER_TEMP/$prefix/bookmarklet-model.tar.gz"
    if [[ -f "$archive" ]]; then
        tag_var="${prefix}_TAG"
        version=${!tag_var}
        version=${version#v}
        python3 .github/scripts/stage-bookmarklet-model.py "$archive" "$BOOKMARKLET_OUTPUT/bookmarklet/$version/model"
    fi
done
