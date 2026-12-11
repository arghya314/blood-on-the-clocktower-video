// Relay credentials belong to this browser tab only. They never go into a room
// invite, signaling message, or GitHub file.
const relayKey = 'blood-on-the-clocktower.rtc.relay.v1:' + new URL('./', import.meta.url).pathname;

function checkedRelay(input) {
  const url = String(input.url || '').trim();
  // ICE URLs have no "//"; IPv6 literals are bracketed.
  const endpoint = /^turns?:(?:[\w.-]+|\[[\da-f:.]+\])(?::(\d{1,5}))?(?:\?transport=(?:tcp|udp))?$/i.exec(url);
  if (!endpoint || url.length > 300 || (endpoint[1] && (+endpoint[1] < 1 || +endpoint[1] > 65535))) {
    throw new Error('Enter a TURN address such as turns:relay.example.com:5349.');
  }
  const username = String(input.username || '').trim();
  const credential = String(input.credential || '');
  if (!username || !credential) throw new Error('Enter the username and password from your relay provider.');
  return {url, username, credential};
}

export function loadRelay() {
  try {
    const raw = globalThis.sessionStorage?.getItem(relayKey);
    return raw ? checkedRelay(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveRelay(value) {
  const relay = value ? checkedRelay(value) : null;
  try {
    if (relay) globalThis.sessionStorage.setItem(relayKey, JSON.stringify(relay));
    else globalThis.sessionStorage.removeItem(relayKey);
  } catch {
    throw new Error('Enable session storage to save relay settings in this tab.');
  }
}

export function iceConfiguration() {
  const iceServers = [{urls:['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302']}];
  const relay = loadRelay();
  if (relay) iceServers.push({urls:relay.url, username:relay.username, credential:relay.credential});
  return {iceServers};
}
