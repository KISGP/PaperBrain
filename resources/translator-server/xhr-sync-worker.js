// Stub for jsdom's xhr-sync-worker.js.
// jsdom calls require.resolve('./xhr-sync-worker.js') at module-load time, so this
// file only needs to exist for the bundle to boot. It is executed only for
// synchronous XHR inside a worker thread, which translation-server does not use.
'use strict';
throw new Error('xhr-sync-worker stub: synchronous XHR is not supported in this bundle');
