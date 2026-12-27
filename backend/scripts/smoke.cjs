// Test only against an isolated instance with a disposable database.
// Deletes only the test cameras. Do not run against user footage.
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const fs = require('node:fs');
const snapshot = process.env.SMOKE_SNAPSHOT;
const fingerprint = async (response) => createHash('sha256')
  .update(new Uint8Array(await response.arrayBuffer())).digest('hex');
const { io } = require('socket.io-client');
const { setTimeout: delay } = require('node:timers/promises');
const base = process.env.SMOKE_URL || 'http://127.0.0.1:5004';
const sockets = [];
const cameras = [];
const api = async (path, token, method = 'GET', body, expected = 200, extra = {}) => {
  const response = await fetch(base + path, {
    method, headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: 'Bearer ' + token }), ...extra,
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(95000),
  });
  assert.equal(response.status, expected, method + ' ' + path + ' returned ' + response.status);
  return response;
};
const connect = (token) => new Promise((resolve, reject) => {
  const socket = io(base, { auth: {token}, transports: ['websocket'], reconnection: false, timeout: 5000 });
  sockets.push(socket);
  socket.once('connect_error', err => token ? reject(err) : resolve(null));
  socket.once('connect', () => resolve(socket));
});
async function smoke() {
  const health = await (await api('/health')).json();
  assert.equal(health.database, 'connected');
  if (snapshot && fs.existsSync(snapshot)) {
    const {email, password, route, url, hash} = JSON.parse(fs.readFileSync(snapshot, 'utf8'));
    const {accessToken} = await (await api('/auth/login', null, 'POST', {email, password})).json();
    await api(route, accessToken);
    assert.equal(await fingerprint(await api(url, accessToken)), hash);
    const connection = await (await api(route + '/connect', accessToken, 'POST')).json();
    assert.equal(connection.status, 'CONNECTED');
    await api(route + '/disconnect', accessToken, 'POST');
    console.log('PASS restored login, byte-identical clip and encrypted camera settings');
    return;
  }
  const credentials = () => ({
    email: randomUUID() + '@example.test', password: randomUUID(),
    registrationCode: process.env.REGISTRATION_CODE,
  });
  const first = credentials();
  if (first.registrationCode) await api('/auth/register', null, 'POST', {...first, registrationCode:'invalid'}, 403);
  await api('/auth/register', null, 'POST', first, 201);
  const login = await api('/auth/login', null, 'POST', {email:first.email, password:first.password});
  const cookie = login.headers.getSetCookie()[0].split(';')[0];
  assert.ok(cookie.startsWith('cb_media='));
  const {accessToken: owner, refreshToken} = await login.json();
  await api('/auth/refresh', null, 'POST', {refreshToken});
  const other = (await (await api('/auth/register', null, 'POST', credentials(), 201)).json()).accessToken;
  assert.equal(await connect(null), null);
  const a = await connect(owner);
  const b = await connect(other);
  const events = [], foreign = [];
  a.on('camera:event', e => events.push(e));
  b.onAny((name) => foreign.push(name));
  const rtspUrl = process.env.SMOKE_RTSP;
  const device = await (await api('/cameras', owner, 'POST', {
    name: 'Integration camera', pluginType: rtspUrl ? 'RTSP' : 'MOCK',
    connectionConfig: rtspUrl ? {rtspUrl} : {connectDelayMs:20},
  }, 201)).json();
  assert.equal(device.connectionConfig.rtspUrl, undefined);
  const route = '/cameras/' + device.id;
  cameras.push([route, owner]);
  await api(route, other, 'GET', undefined, 404);
  if (rtspUrl) await api(route + '/recordings/start', owner, 'POST', undefined, 400);
  await api(route, owner, 'PATCH', { name: 'Hallway' });
  const result = await (await api(route + '/connect', owner, 'POST')).json();
  assert.equal(result.status, 'CONNECTED');
  const playlist = result.streamSource.url;
  await api(playlist, null, 'GET', undefined, 401);
  await api(playlist, other, 'GET', undefined, 404);
  const hls = await (await api(playlist, null, 'GET', undefined, 200, {cookie})).text();
  assert.ok(hls.includes('#EXTM3U'));
  const segment = playlist.replace('stream.m3u8', hls.split('\n').find(line=>line.endsWith('.ts')));
  assert.ok((await (await api(segment, owner)).arrayBuffer()).byteLength > 188);
  await api(segment, other, 'GET', undefined, 404);
  await api(route + '/recordings/start', owner, 'POST');
  await api(route + '/recordings/start', owner, 'POST', undefined, 400);
  await delay(4000);
  const recording = await (await api(route + '/recordings/stop', owner, 'POST')).json();
  assert.ok(!recording.failed && recording.finishedAt && recording.sizeBytes > 0);
  const url = recording.videoUrl;
  await api(url, null, 'GET', undefined, 401);
  await api(url, other, 'GET', undefined, 404);
  const partial = await api(url, null, 'GET', undefined, 206, {cookie, Range:'bytes=0-100'});
  assert.equal((await partial.arrayBuffer()).byteLength, 101);
  assert.equal((await (await api(url, owner, 'GET', undefined, 206, {Range:'bytes=-64'})).arrayBuffer()).byteLength, 64);
  await api(url, owner, 'GET', undefined, 416, {Range: 'bytes=999999999999-'});
  console.log('PASS database, auth, camera CRUD, ' + device.pluginType + ' to HLS, recording, ranges, account isolation');
  if (process.env.CHECK_YOLO) {
    for (const target of ['/detect', '/recordings/' + recording.id + '/detect']) {
      const event = await (await api(route + target, owner, 'POST')).json();
      assert.ok(event.payload.detections.some(box => box.label === 'person'));
      console.log('PASS YOLO person on ' + target);
    }
  }
  await api(route + '/events/trigger', owner, 'POST', {type:'MOTION'});
  await delay(500);
  assert.ok(events.some(e => e.type === 'MOTION' && e.cameraId === device.id));
  assert.deepEqual(foreign, []);
  assert.ok((await (await api(route + '/recordings', owner)).json()).some(rec => rec.trigger === 'EVENT'));
  await api(route + '/disconnect', owner, 'POST');
  await api(playlist, owner, 'GET', undefined, 404);
  console.log('PASS event recording, WebSocket isolation and disconnect');
  if (snapshot) {
    fs.writeFileSync(snapshot, JSON.stringify({
      email:first.email, password:first.password, route, url,
      hash:await fingerprint(await api(url, owner)),
    }), {flag:'wx', mode:0o600});
    cameras.length = 0; // Keep this disposable fixture for the restore rehearsal.
  }
}
smoke().finally(async () => {
  sockets.forEach(s => s.disconnect());
  for (const [route,owner] of cameras) await api(route,owner,'DELETE');
}).catch(err => {console.error(err); process.exitCode = 1});
