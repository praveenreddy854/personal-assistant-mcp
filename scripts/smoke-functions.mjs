import 'dotenv/config';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const url=new URL(process.env.PUBLIC_URL??'http://localhost:7071');
const local=['localhost','127.0.0.1','[::1]'].includes(url.hostname);
assert(url.protocol==='https:'||(local&&url.protocol==='http:'),'Use HTTPS outside localhost.');
assert(url.href===url.origin+'/','PUBLIC_URL must be the server origin without /mcp.');
const base=url.origin,mode=process.env.AUTH_MODE??(local?'development':'oidc');
assert(['oidc','development','token'].includes(mode),'Unknown AUTH_MODE.');
assert(mode!=='development'||local,'Development tokens are local only.');
const token=mode==='token'?process.env.MEMORY_TOKEN??process.env.MCP_ACCESS_TOKEN:
  mode==='development'?process.env.DEV_TOKEN??process.env.MCP_ACCESS_TOKEN:process.env.MCP_ACCESS_TOKEN;
assert(token,'Set MEMORY_TOKEN for family access, MCP_ACCESS_TOKEN for OAuth or DEV_TOKEN for local development.');
assert.equal((await fetch(base+'/healthz')).status,200);
if(mode==='oidc'){
  const response=await fetch(base+'/.well-known/oauth-protected-resource/mcp');
  assert.equal(response.status,200,'OAuth discovery failed.');
  const metadata=await response.json();
  assert.equal(metadata.resource,base+'/mcp');
  assert(metadata.authorization_servers?.length,'Missing authorization server.');
}
const client=new Client({name:'functions-host-smoke',version:'1.0.0'});
try{
  await client.connect(new StreamableHTTPClientTransport(new URL(base+'/mcp'),{requestInit:{headers:{Authorization:`Bearer ${token}`},redirect:'error'}}));
  const tools=(await client.listTools()).tools;
  for(const name of ['whoami','remember','recall','forget','decide_change','start_form','pair_form','record_form_fields','get_form','finalize_form','discard_form'])
    assert(tools.some(tool=>tool.name===name),`Missing tool ${name}`);
  const result=await client.callTool({name:'whoami',arguments:{}});
  assert(!result.isError&&result.structuredContent?.subject,'Identity check failed.');
  const issuer=result.structuredContent.issuer;
  assert(mode==='token'?issuer==='family-token':mode==='development'?issuer==='local-development':
    typeof issuer==='string'&&issuer.startsWith('https://'),'Unexpected authentication mode.');
  console.log(`Functions host verified: ${mode} auth, health, SDK initialization, ${tools.length} tools, identity.`);
}finally{await client.close();}
