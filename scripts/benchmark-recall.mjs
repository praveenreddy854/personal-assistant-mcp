import 'dotenv/config';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const endpoint=new URL(process.env.PUBLIC_URL);
assert(endpoint.href===endpoint.origin+'/'&&endpoint.protocol==='https:','Set PUBLIC_URL to an HTTPS origin.');
const token=process.env.MEMORY_TOKEN??process.env.MCP_ACCESS_TOKEN;
assert(token,'Set the matching MCP bearer token.');
const cases=process.argv[2]?JSON.parse(readFileSync(process.argv[2],'utf8')):[
  {question:'What is my preferred assistant name?',level:0},
  {question:'Which programming languages and tools do I use?',level:1},
  {question:'What is my occupation?',level:2}
];
assert(Array.isArray(cases)&&cases.length>0&&cases.length<=20);
const runs=Number(process.env.RECALL_RUNS??3);
assert(Number.isInteger(runs)&&runs>=1&&runs<=30);
const client=new Client({name:'recall-benchmark',version:'1'});
const call=async ({question,level},mode)=>{
  const start=performance.now();
  const result=await client.callTool({name:'recall',arguments:{question,level,mode}},undefined,{timeout:105000});
  const elapsed=performance.now()-start;
  const content=result.structuredContent;
  assert(!result.isError&&content?.claims?.length,'Missing result. Use questions supported by this vault.');
  const ids=new Set(content.claims.map(c=>c.id));
  const supported=content.evidence.filter(e=>e.relation==='supports'&&e.quote);
  assert([...ids].every(id=>supported.some(e=>e.claim_id===id)),'Missing source evidence.');
  return {elapsed,ids,fast:content.mode==='fast',truncated:content.truncated};
};
const percentile=(samples,f)=>Math.round([...samples].sort((a,b)=>a-b)[Math.ceil(f*samples.length)-1]);
try{
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp',endpoint),{requestInit:{headers:{Authorization:'Bearer '+token},redirect:'error'}}));
  const schema=(await client.listTools()).tools.find(t=>t.name==='recall')?.inputSchema;
  assert(schema?.properties?.mode?.enum?.includes('auto'),'Deploy the auto mode before comparing.');
  const first=await call(cases[0],'auto');
  console.log({firstAutoMs:Math.round(first.elapsed)});
  const semantic=[],automatic=[];
  let direct=0,missing=0,extra=0;
  for(let i=0;i<runs;i++)for(const item of cases){
    // Alternate order to reduce bias from warm connections.
    const a=await call(item,i%2?'auto':'answer');
    const b=await call(item,i%2?'answer':'auto');
    const [before,after]=i%2?[b,a]:[a,b];
    semantic.push(before.elapsed);automatic.push(after.elapsed);
    if(after.fast)direct++;
    for(const id of before.ids)if(!after.ids.has(id))missing++;
    for(const id of after.ids)if(!before.ids.has(id))extra++;
    if(after.truncated)process.exitCode=1;
  }
  const ratio=percentile(semantic,.5)/Math.max(1,percentile(automatic,.5));
  console.log({pairs:semantic.length,direct,semanticP50Ms:percentile(semantic,.5),autoP50Ms:percentile(automatic,.5),
    semanticP95Ms:percentile(semantic,.95),autoP95Ms:percentile(automatic,.95),medianSpeedup:Number(ratio.toFixed(2)),
    baselineClaimsMissing:missing,additionalClaims:extra});
  if(missing||ratio<10)process.exitCode=1;
}finally{await client.close();}
