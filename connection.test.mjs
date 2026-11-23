import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { monitorConnection } from './connection.mjs';
function fixture() {
  let time = 0, restarts = 0, state;
  const logs = [], bot = new EventEmitter(), ws = new EventEmitter();
  ws.readyState = 1; bot.gateway = {currentWs: ws};
  const m = monitorConnection({bot, config:{tickMs:10,staleMs:120,recoverMs:180}, now:()=>time,
    persist:v=>state=v, log:v=>logs.push(v), restart:()=>restarts++});
  return {bot,ws,m,logs,set time(v){time=v},get state(){return state},get restarts(){return restarts}};
}
test('silent disconnect triggers one recovery, without resubmitting work',()=>{
  const f=fixture(); f.m.tick(); f.bot.emit('ready'); f.m.tick(); assert.equal(f.state.state,'online');
  f.time=121; f.m.tick(); assert.equal(f.state.state,'disconnected'); f.time=301; f.m.tick(); f.m.tick(); assert.equal(f.restarts,1);
});
test('heartbeat packets and resumed sessions keep connection online',()=>{
  const f=fixture(); f.m.tick(); f.bot.emit('resumed'); f.time=100; f.ws.emit('message','heartbeat'); f.time=200; f.m.tick(); assert.equal(f.state.state,'online'); f.m.stop(); assert.equal(f.ws.listenerCount('message'),0);
});
test('permission rejection blocks automatic retries and strips sensitive log text',()=>{
  const f=fixture(); f.m.logger.info('[private-id] WebSocket closed: 4915 secret-token'); f.time=1000; f.m.tick(); assert.equal(f.state.state,'blocked'); assert.equal(f.restarts,0); assert.ok(!f.logs.join('').includes('secret-token'));
});
test('missing socket is recovered and invalid configuration fails loudly',()=>{
  const f=fixture(); delete f.bot.gateway; f.time=181; f.m.tick(); assert.equal(f.restarts,1);
  assert.throws(()=>monitorConnection({config:{}}),/invalid-connection/);
});
