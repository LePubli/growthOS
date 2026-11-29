/* Pont limité à GrowthOS : aucun jeton ni cookie n'est lu par l'extension. */
(() => {
  if (window.top !== window) return;
  const CHANNEL = 'growthos-pagesjaunes-device-v1';
  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL || data.direction !== 'to-extension') return;
    if (typeof data.requestId !== 'string' || data.requestId.length > 80 || !['ping', 'search', 'enrich', 'get-captures', 'get-drafts','ack-import','begin-task','get-task-result','ack-task','device-begin','device-get','device-ack','device-cancel','device-show','erep-begin','erep-get','erep-ack','erep-cancel','erep-show'].includes(data.action)) return;
    chrome.runtime.sendMessage({ action: data.action, payload: data.payload }, (response) => {
      const failure = chrome.runtime.lastError?.message;
      window.postMessage({
        channel: CHANNEL, direction: 'from-extension', requestId: data.requestId,
        ok: !failure && response?.ok === true,
        results: response?.results || [],
        drafts: response?.drafts || [],
        profile: response?.profile || null,
        task: response?.task || null,
        deviceRun: response?.deviceRun || null,
        erepRun: response?.erepRun || null,
        warnings: response?.warnings || [],
        version: response?.version || chrome.runtime.getManifest().version,
        extensionId: response?.extensionId || chrome.runtime.id,
        error: failure || response?.error || null,
      }, window.location.origin);
    });
  });
  window.postMessage({ channel: CHANNEL, direction: 'from-extension', action: 'ready' }, window.location.origin);
})();
