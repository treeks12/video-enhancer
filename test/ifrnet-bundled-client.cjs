// The bundled Store model must not depend on an absent background script.
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../neural/client.js'),'utf8');
async function check(personal){
 const events=[];
 const api={VE_BUILD:{personal},Uint8Array,
  chrome:{runtime:{getURL:p=>'ext://'+p,sendMessage:async({type})=>{
   events.push(type);return {ok:true,installed:false};
  }}},
  VENeuralSpec:{verifyBytes:async bytes=>{events.push('verify');assert.deepEqual([...bytes],[10,20]);}},
  fetch:async url=>{events.push(url);return {ok:true,arrayBuffer:async()=>Uint8Array.of(10,20).buffer};}
 };
 vm.runInNewContext(source,api);
 const client=api.VENeuralClient;
 const [a,b]=await Promise.all([client.load(),client.load()]);
 assert.equal(a,b);assert.equal(await client.load(),a);
 const expected=[...(personal?['ve-model-status']:[]),'ext://models/ifrnet.bin','verify'];
 assert.deepEqual(events,expected);
 client.clear();await client.load();assert.deepEqual(events,[...expected,...expected]);
}
(async()=>{await check(false);await check(true);console.log('PASS: Store skips model service, Personal retains it, bundled bytes are verified and cached');})()
 .catch(error=>{console.error(error);process.exitCode=1;});
