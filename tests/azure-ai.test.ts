import { it,expect,vi } from 'vitest';
import { AzureAI } from '../src/ai.js';
import { loadConfig } from '../src/config.js';
import { telemetry,type TelemetryItem } from '../src/telemetry.js';
import { context,cosmosEnv } from './helpers.js';
const config=()=>loadConfig({NODE_ENV:'test',PUBLIC_URL:'http://localhost:3000',...cosmosEnv,AUTH_MODE:'development',DEV_TOKEN:'x'.repeat(40),
  AZURE_OPENAI_ENDPOINT:'https://memory-example.openai.azure.com',AZURE_OPENAI_CHAT_DEPLOYMENT:'memory-reasoning',AZURE_OPENAI_EMBEDDING_DEPLOYMENT:'memory-embedding',AZURE_OPENAI_API_KEY:'unit-test-key-not-a-secret'});
it('decodes extensible JSON values through a fixed structured-output wire contract',async()=>{
  const response={clarification:null,entities:[],claims:[{subject_ref:'self',predicate:'sleep',object_ref:null,value_json:'{"hours":7,"unit":"hours"}',domain:'health',valid_from:null,valid_to:null,modality:'asserted',qualifiers_json:'{}',quote:'I sleep 7 hours',value_quote:'7 hours',change:'add',replaces:[]}]};
  const fetcher=vi.fn(async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]}),{status:200}));
  const ai=new AzureAI(config(),fetcher as any);
  const result=await ai.extract('I sleep 7 hours',context,{revision:0,entities:[],claims:[],truncated:false});
  expect(result.claims[0]?.value).toEqual({hours:7,unit:'hours'});
  const [url,request]=fetcher.mock.calls[0] as any;
  expect(url).toBe('https://memory-example.openai.azure.com/openai/v1/chat/completions');
  const body=JSON.parse(request.body);expect(body.response_format.json_schema.strict).toBe(true);
  expect(JSON.stringify(body.response_format.json_schema.schema)).not.toContain('$defs');
});
it('batches embeddings, restores response ordering, and rejects missing vectors',async()=>{
  const a=Array(1536).fill(0),b=Array(1536).fill(0);a[0]=1;b[1]=1;
  const fetcher=vi.fn(async()=>new Response(JSON.stringify({data:[{index:1,embedding:b},{index:0,embedding:a}]})));
  const ai=new AzureAI(config(),fetcher as any);
  expect(await ai.embedMany(['first','second'])).toEqual([a,b]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse((fetcher.mock.calls[0] as any)[1].body).input).toEqual(['first','second']);
  await expect(ai.embedMany(['only one'])).rejects.toMatchObject({code:'ai_invalid_embedding'});
});
it('refuses external model endpoints and returns sanitized provider failures',async()=>{
  expect(()=>new AzureAI({...config(),AZURE_OPENAI_ENDPOINT:'https://api.external.example'})).toThrow('Azure-hosted');
  const ai=new AzureAI(config(),(async()=>new Response('sensitive provider error',{status:429})) as any);
  await expect(ai.embed('query')).rejects.toMatchObject({code:'ai_unavailable',status:503});
});
it('rejects truncated model responses instead of committing partial extraction',async()=>{
  const ai=new AzureAI(config(),(async()=>new Response(JSON.stringify({choices:[{finish_reason:'length',message:{content:'{"claims":['}}]}))) as any);
  await expect(ai.extract('A statement',context,{revision:0,entities:[],claims:[],truncated:false})).rejects.toMatchObject({code:'ai_incomplete'});
});
it('answers at the requested calendar date and defaults to the current timestamp',async()=>{
  const dates:string[]=[];
  const response={answer:'Unknown',used_claim_ids:[],missing_information:['Birthday'],conflicts:[]};
  const ai=new AzureAI(config(),async(_url,init)=>{
    const body=JSON.parse(String(init?.body));
    dates.push(JSON.parse(body.messages[1].content).as_of);
    return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(response)}}]});
  });
  await ai.answer('How old was I?',2,[],'2021-01-01');
  const before=Date.now();
  await ai.answer('How old am I?',2,[]);
  expect(dates[0]).toBe('2021-01-01');
  expect(Date.parse(dates[1]!)).toBeGreaterThanOrEqual(before);
  expect(Date.parse(dates[1]!)).toBeLessThanOrEqual(Date.now());
});
it('reports a content-filter rejection as non-retryable without exposing provider text',async()=>{
  const filtered=JSON.stringify({error:{code:'content_filter',message:'The response was filtered due to the prompt triggering the content management policy.'}});
  const ai=new AzureAI(config(),(async()=>new Response(filtered,{status:400})) as any);
  const error=await ai.extract('A statement',context,{revision:0,entities:[],claims:[],truncated:false}).catch(e=>e);
  expect(error).toMatchObject({code:'ai_content_filtered',status:422});
  expect(error.message).not.toContain('content management policy');
});
it('reports a filtered completion returned with HTTP 200 as a content-filter rejection',async()=>{
  const body=JSON.stringify({choices:[{finish_reason:'content_filter',message:{content:''}}]});
  const ai=new AzureAI(config(),(async()=>new Response(body,{status:200})) as any);
  await expect(ai.extract('A statement',context,{revision:0,entities:[],claims:[],truncated:false})).rejects.toMatchObject({code:'ai_content_filtered',status:422});
});
it('records unusable model output as a failed call, and withholds provider text when content logging is off',async()=>{
  const items:TelemetryItem[]=[],stop=telemetry.listen(item=>items.push(item));
  try{
    await telemetry.start({content:false,role:'test'});
    const invalid=new AzureAI(config(),(async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:'not json'}}]}),{status:200})) as any);
    await expect(invalid.extract('A statement',context,{revision:0,entities:[],claims:[],truncated:false})).rejects.toMatchObject({code:'ai_invalid_output'});
    const broken=new AzureAI(config(),(async()=>{throw new SyntaxError('Unexpected token in private model output');}) as any);
    await expect(broken.embed('text')).rejects.toMatchObject({code:'ai_unavailable'});
  }finally{stop();await telemetry.start({content:true,role:'test'});}
  expect(items.map(i=>i.properties)).toEqual([
    expect.objectContaining({kind:'memory_extraction',ok:'false',http_status:'200',error_code:'ai_invalid_output'}),
    expect.objectContaining({kind:'embedding',ok:'false',error_code:'ai_unavailable'})]);
  expect(JSON.stringify(items)).not.toContain('private model output');
});
it('records a reply that fails decoding or domain validation as a failed call',async()=>{
  const reply=(content:unknown)=>new AzureAI(config(),(async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]}),{status:200})) as any);
  const claim={subject_ref:'self',predicate:'height',object_ref:null,value_json:'{not json',domain:'health',valid_from:null,valid_to:null,modality:'asserted',
    qualifiers_json:'{}',quote:'I am tall.',value_quote:'tall',change:'add',replaces:[]};
  const items:TelemetryItem[]=[],stop=telemetry.listen(item=>items.push(item));
  try{
    await expect(reply({clarification:null,entities:[],claims:[claim]}).extract('I am tall.',context,{revision:0,entities:[],claims:[],truncated:false})).rejects.toMatchObject({code:'ai_invalid_output'});
    await expect(reply({answer:'Yes.',used_claim_ids:['not-a-uuid'],missing_information:[],conflicts:[]}).answer('Am I tall?',2,[])).rejects.toMatchObject({code:'ai_invalid_output'});
  }finally{stop();}
  expect(items.map(i=>i.properties)).toEqual([
    expect.objectContaining({kind:'memory_extraction',ok:'false',error_code:'ai_invalid_output'}),
    expect.objectContaining({kind:'memory_answer',ok:'false',error_code:'ai_invalid_output'})]);
});
it('records an answer citing an unknown claim, or with no citations or gaps, as a failed call',async()=>{
  const reply=(content:unknown)=>new AzureAI(config(),(async()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(content)}}]}),{status:200})) as any);
  const records=[{claims:[{id:'11111111-1111-4111-8111-111111111111'}]}];
  const items:TelemetryItem[]=[],stop=telemetry.listen(item=>items.push(item));
  try{
    await expect(reply({answer:'Yes.',used_claim_ids:['22222222-2222-4222-8222-222222222222'],missing_information:[],conflicts:[]}).answer('Q?',2,records)).rejects.toMatchObject({code:'ai_invalid_output'});
    await expect(reply({answer:'Yes.',used_claim_ids:[],missing_information:[],conflicts:[]}).answer('Q?',2,records)).rejects.toMatchObject({code:'ai_invalid_output'});
    expect((await reply({answer:'Yes.',used_claim_ids:[records[0]!.claims[0]!.id],missing_information:[],conflicts:[]}).answer('Q?',2,records)).answer).toBe('Yes.');
  }finally{stop();}
  expect(items.map(i=>i.properties.ok)).toEqual(['false','false','true']);
});
