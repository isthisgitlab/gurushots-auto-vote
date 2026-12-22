// oxlint-disable-next-line frame-guard/no-unfiltered-frame-send -- only check absence; never retain or use the opener
if (window.top === window && window.opener === null) {
    (globalThis as { __capacitorBootstrap?: boolean }).__capacitorBootstrap = true;
    void import('./bookmarkletControl').then(({ mountBookmarkletControl }) => mountBookmarkletControl());
}
