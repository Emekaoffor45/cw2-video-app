const { DefaultAzureCredential } = require('@azure/identity');

const API = 'https://api.videoindexer.ai';
const names = (list, max) => (list || []).map((x) => x.name || x.text).filter(Boolean).slice(0, max);

// Turns the long Video Indexer report into one sentence for people and one line of text for search.
function readReport(report) {
  const summary = report.summarizedInsights || {};
  const labels = names(summary.labels, 8);
  const keywords = names(summary.keywords, 8);
  const insights = ((report.videos || [])[0] || {}).insights || {};
  const spoken = (insights.transcript || []).map((t) => t.text).filter(Boolean).join(' ');
  const description = [
    labels.length ? 'Shows ' + labels.join(', ') + '.' : '',
    keywords.length ? 'Mentions ' + keywords.join(', ') + '.' : '',
  ].filter(Boolean).join(' ');
  return {
    description: description || null,
    searchWords: [...labels, ...keywords, spoken].join(' ').toLowerCase().slice(0, 3000),
  };
}

// Microsoft's explanation, for our logs. Anything after ? in a link is cut, because it can hold access rights.
async function reason(res) {
  const text = await res.text().catch(() => '');
  return text.replace(/\?[^\s"']*/g, '?...').replace(/\s+/g, ' ').slice(0, 400);
}

function createVideoIndexer({ accountId, resourceId, location, credential = new DefaultAzureCredential(), fetchFn = fetch }) {
  const base = API + '/' + location + '/Accounts/' + accountId;
  let saved = { token: null, until: 0 };

  async function call(url, options, what) {
    const res = await fetchFn(url, { ...options, signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw new Error('Video Indexer: ' + what + ' failed with ' + res.status + '. ' + await reason(res));
    return res.json();
  }

  // Signs in with the app's managed identity, so there is no Video Indexer key to store.
  async function token() {
    if (Date.now() < saved.until) return saved.token;
    const arm = await credential.getToken('https://management.azure.com/.default');
    const body = await call('https://management.azure.com' + resourceId + '/generateAccessToken?api-version=2024-01-01', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + arm.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ permissionType: 'Contributor', scope: 'Account' }),
    }, 'sign-in');
    saved = { token: body.accessToken, until: Date.now() + 45 * 60 * 1000 }; // tokens last one hour
    return saved.token;
  }
  const headers = async () => ({ Authorization: 'Bearer ' + await token() });

  return {
    async submit({ name, videoUrl }) {
      const query = new URLSearchParams({ name, videoUrl, privacy: 'Private', language: 'auto' });
      const { id } = await call(base + '/Videos?' + query, { method: 'POST', headers: await headers() }, 'upload');
      return id;
    },
    async remove(indexerId) {
      const res = await fetchFn(base + '/Videos/' + encodeURIComponent(indexerId), {
        method: 'DELETE', headers: await headers(), signal: AbortSignal.timeout(60000),
      });
      if (!res.ok && res.status !== 404) throw new Error('Video Indexer: delete failed with ' + res.status);
    },
    // Returns null while Video Indexer is still working.
    async result(indexerId) {
      const report = await call(base + '/Videos/' + encodeURIComponent(indexerId) + '/Index', { headers: await headers() }, 'result');
      if (report.state === 'Failed') return { failed: true };
      return report.state === 'Processed' ? readReport(report) : null;
    },
  };
}

module.exports = { createVideoIndexer, readReport };
