// Async PDF jobs: submit, poll, fetch the file. No DOM; `fetch` and `sleep`
// can be injected for tests.

const defaultFetch = (...args) => globalThis.fetch(...args);
const defaultSleep = ms => new Promise(r => setTimeout(r, ms));

// A failure the UI can translate: `key` and `params` name a string in
// strings.js. Server-provided text (FastAPI `detail`, a job's error) is
// passed through as is, with no key.
export class JobError extends Error {
    constructor(message, key = null, params = {}) {
        super(message);
        this.name = 'JobError';
        this.key = key;
        this.params = params;
    }
}

// Server text fills "{message}." in the UI's error template: drop its own
// final full stop so the sentence does not end in "..".
export function stripPeriod(text) {
    return String(text).trim().replace(/\.+$/, '');
}

// Poll quickly at first (small maps finish in seconds), then back off
export function pollDelay(attempt) {
    return Math.min(1000 * (attempt + 1), 3000);
}

// A status check can fail on its own (a phone changing networks, a proxy
// hiccup) while the job runs on: only this many failures in a row end the
// wait. A 404 ends it at once: the server no longer knows the job.
const STATUS_TRIES = 3;

// Best error text from a failed response: FastAPI's `detail`, else the status
export async function errorDetail(resp) {
    try {
        const err = await resp.json();
        if (err.detail) return typeof err.detail === 'string' ? err.detail : JSON.stringify(err.detail);
    } catch { /* not JSON */ }
    return `HTTP ${resp.status}`;
}

// Submit a job, wait for it, download the result. Resolves to
// { blob, filename }; rejects with a JobError.
export async function runJob(url, body, { fetch = defaultFetch, sleep = defaultSleep } = {}) {
    const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!resp.ok) {
        // The render queue is full: the server's text is Finnish only, so use
        // our own words. Only this 503 sends Retry-After; a 503 for missing
        // server configuration keeps its own message.
        if (resp.status === 503 && resp.headers?.get?.('Retry-After')) {
            throw new JobError('The service is busy', 'job.busy');
        }
        throw new JobError(stripPeriod(await errorDetail(resp)));
    }
    const { job_id } = await resp.json();

    let result;
    for (let attempt = 0, failures = 0; ; attempt++) {
        await sleep(pollDelay(attempt));
        let sr;
        try {
            sr = await fetch(`/map-status/${job_id}`);
        } catch (err) {
            if (++failures < STATUS_TRIES) continue;
            throw err;
        }
        if (!sr.ok) {
            if (sr.status !== 404 && ++failures < STATUS_TRIES) continue;
            throw new JobError(`Checking the status failed (HTTP ${sr.status})`, 'job.statusFailed', { status: sr.status });
        }
        failures = 0;
        result = await sr.json();
        if (result.status === 'done') break;
        if (result.status === 'error') {
            throw result.error
                ? new JobError(stripPeriod(result.error))
                : new JobError('Creating the file failed', 'job.failed');
        }
    }

    const dr = await fetch(result.download_url);
    if (!dr.ok) throw new JobError(`Downloading failed (HTTP ${dr.status})`, 'job.fetchFailed', { status: dr.status });
    return { blob: await dr.blob(), filename: result.filename || 'fastmap.pdf' };
}
