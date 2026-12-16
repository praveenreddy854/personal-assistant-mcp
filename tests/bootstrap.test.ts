import { it,expect } from 'vitest';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { MemoryService } from '../src/memory.js';
const base={NODE_ENV:'production',PUBLIC_URL:'https://memory.example',COSMOS_ENDPOINT:'https://memory.documents.azure.com/'};
const environment={...base,AUTH_MODE:'oidc'};
it('defaults to family tokens and pauses serving until explicitly enabled',()=>{
  expect(loadConfig(base)).toMatchObject({AUTH_MODE:'token',SERVING_ENABLED:'false',servingEnabled:false});
  expect(loadConfig({...base,SERVING_ENABLED:'true'})).toMatchObject({AUTH_MODE:'token',servingEnabled:true});
  expect(loadConfig(environment)).toMatchObject({AUTH_MODE:'oidc',servingEnabled:false});
});
it.each([loadConfig(base),loadConfig({...environment,SERVING_ENABLED:'false',AUTH_ISSUER:'',AUTH_AUDIENCE:'',AUTH_JWKS_URL:'',AUTHORIZATION_SERVER:''})])('exposes health and blocks memory and capture during $AUTH_MODE bootstrap',async config=>{
  const app=createApp(config,new Proxy({} as MemoryService,{get(){throw new Error('Paused server touched memory');}}));
  const server=app.listen(0,'127.0.0.1');await new Promise<void>(resolve=>server.once('listening',resolve));
  try{
    const base=`http://127.0.0.1:${(server.address() as any).port}`;
    expect((await fetch(base+'/healthz')).status).toBe(200);
    expect((await fetch(base+'/.well-known/oauth-protected-resource/mcp')).status).toBe(config.AUTH_MODE==='token'?404:503);
    for(const [method,path] of [['POST','/mcp'],['GET','/api/identity'],['POST','/api/capture/pair'],['POST','/api/capture/events'],['GET','/api/capture/status'],['POST','/api/capture/checkpoint']]){
      const response=await fetch(base+path,{method,headers:{Authorization:'Bearer forged'}});
      expect(response.status,path).toBe(503);expect((await response.json()).code).toBe('serving_paused');
    }
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
it('still requires complete trusted OIDC configuration before enabling serving',()=>{
  expect(()=>loadConfig({...environment,SERVING_ENABLED:'true'})).toThrow('AUTH_ISSUER is required');
  expect(()=>loadConfig({...environment,SERVING_ENABLED:'false',AUTH_JWKS_URL:'http://insecure.example/keys'})).toThrow('AUTH_JWKS_URL must use HTTPS');
});

it('runs the Functions smoke command with a family token and no OAuth server',async()=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const {memberActor}=await import('../src/db.js');
  const token='synthetic-member-token';
  const config=loadConfig({...base,SERVING_ENABLED:'true'});
  const memory={db:{hasGrant:async(actor:{subject:string})=>actor.subject===memberActor(token).subject}} as unknown as MemoryService;
  const server=createApp(config,memory).listen(0,'127.0.0.1');
  await new Promise<void>(resolve=>server.once('listening',resolve));
  try{
    const base=`http://127.0.0.1:${(server.address() as any).port}`;
    expect((await fetch(base+'/.well-known/oauth-protected-resource/mcp')).status).toBe(404);
    const {stdout}=await promisify(execFile)(process.execPath,['scripts/smoke-functions.mjs'],{
      env:{PUBLIC_URL:base,MEMORY_TOKEN:token,DOTENV_CONFIG_PATH:'/dev/null'},timeout:15000});
    expect(stdout).toContain('11 tools');
    expect(stdout).not.toContain(token);
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
});
