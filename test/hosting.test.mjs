import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import { createServer } from '../server.mjs';

async function serve(t) {
  let clock = Date.now();
  const server = await createServer({ now: () => clock, externalURL: 'https://game.example' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = 'http://127.0.0.1:' + server.address().port;
  return {
    url: origin,
    setTime: t => { clock = t; },
    async post(path, body, status = 200, requestOrigin = origin) {
      const response = await fetch(origin + path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: requestOrigin },
        body: JSON.stringify(body)
      });
      const data = await response.json();
      assert.equal(response.status, status, data.error);
      return data;
    }
  };
}

test('the health route, playable invitation page and LAN download ship together', async t => {
  const app = await serve(t);
  const health = await fetch(app.url + '/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  const info = await fetch(app.url + '/api/info');
  assert.deepEqual(await info.json(), { version: 42, hosted: true, lan: false, urls: [], maxPlayers: 8 });

  const response = await fetch(app.url + '/?room=ABCDEF');
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/html/);
  const html = await response.text();
  assert.match(html, /<title>Horizon Coast V42\b/);
  assert.match(html, /id="lanMenuBtn"/);
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0);
  for (const [, source] of scripts) new Script(source);
  const head = await fetch(app.url + '/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('etag'), response.headers.get('etag'));
  const downloadPath = html.match(/<a\s+[^>]*id="lanDownload"[^>]*href="([^"]+)"/)?.[1];
  assert.ok(downloadPath, 'The lobby should link to the LAN kit.');
  const kit = await fetch(new URL(downloadPath, response.url));
  assert.equal(kit.headers.get('content-type'), 'application/zip');
  assert.equal(kit.headers.get('content-disposition'), 'attachment; filename="Horizon-Coast-LAN-V42.zip"');
  assert.deepEqual(Buffer.from(await kit.arrayBuffer()), await readFile(new URL('../horizon-coast-lan.zip', import.meta.url)));
  assert.equal((await fetch(app.url + '/room.mjs')).status, 404);
});

test('two independent players can accept an invitation, start and leave a hosted race', async t => {
  const app = await serve(t);
  const create = '/api/rooms/create';
  const host = await app.post(create, { name: 'Юрий', clientKey: 'a'.repeat(32) }, 201, 'https://game.example');
  const code = host.snapshot.code;
  assert.match(code, /^[A-Z0-9]{6}$/);
  const retry = await app.post(create, { clientKey: 'a'.repeat(32) }, 201);
  assert.equal(retry.token, host.token);
  const path = '/api/rooms/' + code + '/';
  const guest = await app.post(path + 'join', { name: 'Ника' });
  assert.notEqual(guest.token, host.token);
  assert.equal(guest.snapshot.players.length, 2);
  await app.post(path + 'ready', { token: host.token, ready: true });
  await app.post(path + 'ready', { token: guest.token, ready: true });
  const { snapshot } = await app.post(path + 'start', { token: host.token });
  assert.equal(snapshot.phase, 'countdown');
  app.setTime(snapshot.startAt + 1);
  for (const player of [host, guest]) {
    const reply = await app.post(path + 'sync', { token: player.token });
    assert.equal(reply.snapshot.phase, 'racing');
    assert.equal(reply.snapshot.raceId, snapshot.raceId);
    assert.equal(reply.snapshot.players.length, 2);
  }
  await app.post(path + 'leave', { token: guest.token });
  await app.post(path + 'leave', { token: host.token });
  await app.post(path + 'join', { name: 'Ника' }, 404);
});

test('public matchmaking groups drivers, carries car choices, excludes private and racing rooms', async t => {
  const app = await serve(t);
  const quickMatch = '/api/rooms/match';
  const locked = await app.post('/api/rooms/create', { name: 'Друг' }, 201);
  const a = await app.post(quickMatch, { name: 'Тесла', vehicleModel: 'roadster', evStage: 2 }, 201);
  const code = a.snapshot.code;
  assert.notEqual(code, locked.snapshot.code);
  assert.equal(a.snapshot.publicMatch, true);
  const data = { vehicleModel: 'rally', clientKey:'z'.repeat(32), evStage: 2 };
  const b = await app.post(quickMatch, data, 201);
  assert.equal(b.snapshot.code, code);
  const same = await app.post(quickMatch, data, 201);
  assert.equal(b.token, same.token);
  assert.deepEqual(b.snapshot.players.map(p => [p.vehicleModel,p.evStage]), [['roadster',2],['rally',0]]);
  for (const player of [a,b]) await app.post('/api/rooms/'+code+'/ready', {token:player.token, ready:true});
  await app.post('/api/rooms/'+code+'/start', {token:a.token});
  const next = await app.post(quickMatch, {vehicleModel:'unknown',evStage:99}, 201);
  assert.notEqual(next.snapshot.code, code);
  assert.equal(next.snapshot.players[0].vehicleModel, 'coast');
  const remaining = await Promise.all(Array.from({length:8},()=>app.post(quickMatch, {},201)));
  assert.equal(remaining.filter(r=>r.snapshot.code===next.snapshot.code).length,7);
  assert.equal(remaining.at(-1).snapshot.maxPlayers,8);
});

test('a Rocket shares thrust and full-speed motion with a second driver', async t => {
  const app = await serve(t);
  const match = '/api/rooms/match';
  const host = await app.post(match, { name: 'Rocket', vehicleModel: 'roadster', evStage: 3 }, 201);
  const guest = await app.post(match, { name: 'Track', vehicleModel: 'roadster', evStage: 2 }, 201);
  assert.equal(host.snapshot.code, guest.snapshot.code);
  const room = '/api/rooms/' + host.snapshot.code + '/';
  const driver = (reply, id) => reply.snapshot.players.find(player => player.id === id);
  assert.equal(driver(guest, host.playerId).evStage, 3);

  const grid = driver(guest, host.playerId);
  const warmup = await app.post(room + 'sync', {
    token: host.token, cruising: true, seq: 1,
    pose: { x: grid.x, z: grid.z, a: grid.a, speed: 0, rocketPower: 1 }
  });
  assert.equal(driver(warmup, host.playerId).rocketPower, 1);
  for (const pilot of [host,guest]) await app.post(room + 'ready', { token: pilot.token, ready: true });
  const start = await app.post(room + 'start', { token: host.token });
  assert.equal(driver(start, host.playerId).rocketPower, 0);

  const raceId = start.snapshot.raceId;
  app.setTime(start.snapshot.startAt + 110);
  const first = driver(start, host.playerId);
  const distance = 115 * .11;
  const rocketPose = { x: first.x + Math.sin(first.a)*distance, z: first.z + Math.cos(first.a)*distance,
    a: first.a, speed: 115, rocketPower: .85 };
  const motion = await app.post(room + 'sync', { token: host.token, raceId, seq: 1, pose: rocketPose });
  const regular = driver(start, guest.playerId);
  const peer = await app.post(room + 'sync', { token: guest.token, raceId, seq: 1,
    pose: { x: regular.x, z: regular.z, a: regular.a, speed: 0, rocketPower: 1 } });
  for (const view of [motion,peer]) {
    const rocket = driver(view, host.playerId);
    assert.equal(rocket.evStage, 3);
    assert.equal(rocket.rocketPower, .85);
    assert.equal(rocket.posRev, first.posRev);
    assert.equal(rocket.x, rocketPose.x);
    assert.equal(rocket.z, rocketPose.z);
    assert.equal(rocket.speed, 115);
    assert.equal(driver(view, guest.playerId).rocketPower, 0);
  }
  app.setTime(start.snapshot.startAt + 1100);
  const stale = await app.post(room + 'sync', { token: guest.token });
  assert.equal(driver(stale, host.playerId).rocketPower, 0);
  const invalid = await app.post(room + 'sync', { token: host.token, raceId, seq: 2,
    pose: { ...rocketPose, rocketPower: 9 } });
  assert.equal(driver(invalid, host.playerId).rocketPower, 0);
  const burn = await app.post(room + 'sync', { token: host.token, raceId, seq: 3, pose: rocketPose });
  assert.equal(driver(burn, host.playerId).rocketPower, .85);
  const rescue = await app.post(room + 'rescue', { token: host.token, raceId });
  assert.equal(driver(rescue, host.playerId).rocketPower, 0);
});

test('free-roam peers can follow a driver to either new city', async t => {
  const app = await serve(t);
  const host = await app.post('/api/rooms/create', { name: 'Водитель' }, 201);
  const room = '/api/rooms/' + host.snapshot.code + '/';
  const guest = await app.post(room + 'join', { name: 'Наблюдатель' });
  const sync = (token, body = {}) => app.post(room + 'sync', { token, ...body });
  const driver = reply => reply.snapshot.players.find(p => p.id === host.playerId);
  let response = await sync(host.token, { cruising: true });
  let { x, z } = driver(response);
  let sequence = 0, clock = Math.max(Date.now(), host.snapshot.serverNow || 0) + 2000;
  for (const [targetX, targetZ] of [[-260,1660],[-1750,-760]]) {
    const count = Math.ceil(Math.hypot(targetX-x,targetZ-z)/60);
    const dx = (targetX-x)/count, dz = (targetZ-z)/count;
    for (let n = 0; n < count; n++) {
      app.setTime(clock); clock += 1000;
      x += dx; z += dz;
      response = await sync(host.token, { seq: ++sequence, pose: { x, z, a: Math.atan2(dx,dz), speed: Math.hypot(dx,dz) } });
      assert.ok(Math.abs(driver(response).z-z)<.03);
      if (n % 7 === 0) await sync(guest.token);
    }
    const seen = driver(await sync(guest.token));
    assert.ok(Math.hypot(seen.x-targetX,seen.z-targetZ)<.03);
  }
});

test('cruise snapshots carry airborne pose and clear it for earlier clients and rescue', async t => {
  const app = await serve(t);
  const host = await app.post('/api/rooms/create', {name:'Первый'}, 201);
  const room = '/api/rooms/' + host.snapshot.code + '/';
  const peer = await app.post(room + 'join', {name:'Второй'});
  const driver = response => response.snapshot.players.find(row => row.id === host.playerId);
  const start = driver(await app.post(room + 'sync', {token:host.token,cruising:true}));
  const pose = {x:start.x,z:start.z,a:start.a,speed:0};
  await app.post(room+'sync', {token:host.token,seq:1,pose:{...pose,bodyY:28.2,bodyPitch:-.24,bodyRoll:.084}});
  const seen = driver(await app.post(room+'sync', {token:peer.token}));
  assert.deepEqual([seen.bodyY,seen.bodyPitch,seen.bodyRoll],[28.2,-.24,.084]);
  let cleaned = driver(await app.post(room+'sync', {token:host.token,seq:2,pose}));
  assert.equal(cleaned.bodyY,null);
  await app.post(room+'sync', {token:host.token,seq:3,pose:{...pose,bodyY:150}});
  cleaned = driver(await app.post(room+'rescue', {token:host.token}));
  assert.equal(cleaned.bodyY,null);
});

test('two drivers see one timed wreck per accepted damage transition', async t => {
  const app=await serve(t);
  const host=await app.post('/api/rooms/create',{name:'А'},201);
  const path='/api/rooms/'+host.snapshot.code+'/';
  const guest=await app.post(path+'join',{name:'Б'});
  const post=(action,driver,fields={})=>app.post(path+action,{token:driver.token,...fields});
  await post('sync',host,{cruising:true});
  await post('sync',guest,{cruising:true});
  const me=host.snapshot.players[0],pose={x:me.x,z:me.z,a:me.a,bodyY:12,speed:0,wrecked:true,posRev:0};
  const sync=(seq,changes={})=>post('sync',host,{pose:{...pose,...changes},seq,raceId:0});
  assert.equal((await sync(1,{posRev:7})).snapshot.players[0].wreckBurst,null);
  const first=(await sync(2)).snapshot.players[0].wreckBurst;
  assert(first);assert.equal(first.y,12);
  app.setTime(first.at+110);
  assert.deepEqual((await sync(3)).snapshot.players[0].wreckBurst,first);
  assert.deepEqual((await post('sync',guest)).snapshot.players[0].wreckBurst,first);
  app.setTime(first.at+4200);
  assert.equal((await sync(4)).snapshot.players[0].wreckBurst,null);
  assert.equal((await post('sync',guest)).snapshot.players[0].wrecked,true);
  await sync(5,{wrecked:false});
  const again=(await sync(6)).snapshot.players[0].wreckBurst;
  assert.equal(again.id,first.id+1);
  await post('ready',host,{ready:true});await post('ready',guest,{ready:true});
  const grid=(await post('start',host)).snapshot.players[0];
  assert.equal(grid.wrecked,false);assert.equal(grid.wreckBurst,null);
});

test('two room markers remain distinct while custom paint and wheel choices survive joining',async t=>{
  const app=await serve(t);
  const build={paint:'#3377aa',hoodColor:'#efbe7c',roofColor:'#cc5588',lowerColor:'#102203',accent:'auto',
    roofFinish:'carbon',livery:'touring',wheelStyle:'triad',rim:'gold',tireStyle:'track'};
  const host=await app.post('/api/rooms/create',{name:'Лена',color:build.paint,appearance:build},201);
  const path='/api/rooms/'+host.snapshot.code+'/';
  const guest=await app.post(path+'join',{name:'Антон',color:build.paint,appearance:{...build,hoodColor:'#EFBE7C',unsupported:'unused'}});
  const [one,two]=guest.snapshot.players;
  assert.notEqual(one.color,two.color);
  assert.deepEqual(one.appearance,build);
  assert.deepEqual(two.appearance,build);
  const legacy=await app.post(path+'join',{name:'Гость'});
  assert.equal(legacy.snapshot.players.find(p=>p.id===legacy.playerId).appearance,undefined);
  const minimal=await app.post(path+'join',{name:'Ещё один',appearance:{roofColor:42,wheelStyle:'missing',paint:'red'}});
  assert.equal(minimal.snapshot.players.find(p=>p.id===minimal.playerId).appearance,undefined);
});
// A replacement game can keep the separately maintained author credit.
test('the independent credit is attached once and the script is served', async t => {
  const {withWatermark}=await import('../page-credit.mjs');
  const page=withWatermark('<html><head><title>Replacement</title></head><body></body></html>');
  assert.match(page, /<script defer src="watermark\.js"><\/script>/);
  assert.equal(withWatermark(page),page);
  const app=await serve(t);
  const js=await fetch(app.url+'/watermark.js');
  assert.equal(js.status,200);
  assert.match(js.headers.get('content-type'),/javascript/);
  assert.match(await js.text(),/Made by Mark Pridachin/);
});
