const { DefaultAzureCredential } = require('@azure/identity');

const BLOCK_FROM = 4; // Azure's scale is 0 safe, 2 low, 4 medium, 6 high

// Asks Azure AI Content Safety to score a text for hate, sexual content, violence and self-harm.
// It signs in with the app's managed identity, so there is no key to store.
function createContentSafety({ endpoint, credential = new DefaultAzureCredential(), fetchFn = fetch }) {
  const url = endpoint.replace(/\/+$/, '') + '/contentsafety/text:analyze?api-version=2024-09-01';
  return {
    async isHarmful(text) {
      try {
        const { token } = await credential.getToken('https://cognitiveservices.azure.com/.default');
        const res = await fetchFn(url, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, outputType: 'FourSeverityLevels' }),
          signal: AbortSignal.timeout(4000),
        });
        if (!res.ok) throw new Error('answered ' + res.status);
        const { categoriesAnalysis } = await res.json();
        const found = categoriesAnalysis.filter((c) => c.severity >= BLOCK_FROM);
        if (found.length) console.log('Content Safety blocked a text:', found.map((c) => c.category + ' ' + c.severity).join(', '));
        return found.length > 0;
      } catch (err) {
        // If the checker is down, people can still post. We log it, so an alert can pick it up.
        console.error('Content Safety check skipped:', err.message);
        return false;
      }
    },
  };
}

module.exports = { createContentSafety };
