import { createHash } from 'node:crypto';
import { DefaultAzureCredential, type TokenCredential } from '@azure/identity';

// Application Insights telemetry. Metadata (IDs, ranks, scores, counts, timings,
// error codes) is always sent. Memory content (questions, answers, claim values,
// quotes, form values) is sent unless TELEMETRY_CONTENT=false. Content copied to
// Application Insights is retained by its own policy and is NOT removed by forget.
export type TelemetryItem = { name:string; properties:Record<string,string>; measurements:Record<string,number> };
type Data = { props?:Record<string,unknown>; metrics?:Record<string,number|undefined>; content?:unknown };
const chunk=8000,maxChunks=4;
const listeners=new Set<(item:TelemetryItem)=>void>();
let client:any,base:Record<string,string>={},sendContent=true;

// Credentials are never content, even when content logging is on.
const secrets=new Set(['pairing_code','capture_token','token','api-key','authorization']);
const text=(value:unknown)=>typeof value==='string'?value:JSON.stringify(value,(key,v)=>secrets.has(key.toLowerCase())&&v?'[redacted]':v);
export const actorKey=(actor:{issuer:string;subject:string})=>createHash('sha256').update(`${actor.issuer}\n${actor.subject}`).digest('hex').slice(0,16);
export const elapsed=(start:number)=>Math.round((performance.now()-start)*10)/10;

/**
 * Resolve a connection string from an Application Insights resource ID using Entra ID (ARM read).
 * Startup waits for this, so a stalled credential or ARM request gives up after 10 seconds.
 */
async function lookupConnectionString(resourceId:string,credential:TokenCredential){
  const controller=new AbortController(),signal=controller.signal;
  const expired=new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(new Error('Application Insights lookup timed out.')),{once:true}));
  const timer=setTimeout(()=>controller.abort(),10_000);
  try{
    // Race as well, in case a credential ignores the abort signal.
    const token=await Promise.race([credential.getToken('https://management.azure.com/.default',{abortSignal:signal}),expired]);
    const response=await Promise.race([fetch(`https://management.azure.com${resourceId}?api-version=2020-02-02`,{headers:{Authorization:`Bearer ${token?.token}`},signal}),expired]);
    if(!response.ok)throw new Error(`Could not read Application Insights resource (${response.status}).`);
    return (await Promise.race([response.json(),expired])).properties?.ConnectionString as string;
  }finally{clearTimeout(timer);}
}

export const telemetry={
  get content(){return sendContent;},
  get enabled(){return Boolean(client);},
  /**
   * Starts Application Insights. Key-based ingestion uses APPLICATIONINSIGHTS_CONNECTION_STRING as-is.
   * Without a connection string, APPLICATIONINSIGHTS_RESOURCE_ID resolves one and ingestion uses Entra ID.
   * APPLICATIONINSIGHTS_AUTHENTICATION_STRING=Authorization=AAD also forces Entra ID ingestion.
   */
  async start(options:{connectionString?:string;resourceId?:string;authentication?:string;content?:boolean;role:string;credential?:TokenCredential;console?:boolean}){
    sendContent=options.content??true;
    if(client||(!options.connectionString&&!options.resourceId))return false;
    const credential=options.credential??new DefaultAzureCredential();
    const entra=!options.connectionString||/Authorization=AAD/i.test(options.authentication??'');
    const connectionString=options.connectionString||await lookupConnectionString(options.resourceId!,credential);
    process.env.OTEL_SERVICE_NAME??=options.role;
    // CommonJS package: Node exposes module.exports as default; some loaders return it directly.
    const loaded:any=await import('applicationinsights'),insights=typeof loaded.default?.setup==='function'?loaded.default:loaded;
    // Console lines and uncaught exception messages can quote memory content, so the content opt-out turns them off too.
    // Exceptions caught by the service still go through telemetry.exception, which withholds their messages.
    const logs=sendContent&&(options.console??true);
    insights.setup(connectionString).setAutoCollectConsole(logs,logs).setAutoCollectExceptions(sendContent);
    if(entra)insights.defaultClient.config.aadTokenCredential=credential;
    insights.start();
    client=insights.defaultClient;
    return true;
  },
  /** Properties added to every item, e.g. eval run and case identifiers. */
  setBase(props:Record<string,unknown>){base=Object.fromEntries(Object.entries(props).filter(([,v])=>v!==undefined).map(([k,v])=>[k,text(v)]));},
  listen(fn:(item:TelemetryItem)=>void){listeners.add(fn);return ()=>void listeners.delete(fn);},
  event(name:string,data:Data={}){
    // Unconfigured and unobserved: skip serializing tool results and memory content.
    if(!client&&!listeners.size)return;
    const properties:Record<string,string>={...base};
    for(const [key,value] of Object.entries(data.props??{}))if(value!==undefined&&value!==null)properties[key]=text(value).slice(0,chunk);
    if(sendContent&&data.content!==undefined){
      const body=text(data.content)??'';
      for(let i=0;i<maxChunks&&i*chunk<body.length;i++)properties[i?`content_${i+1}`:'content']=body.slice(i*chunk,(i+1)*chunk);
      if(body.length>chunk*maxChunks)properties.content_truncated='true';
    }
    const measurements:Record<string,number>={};
    for(const [key,value] of Object.entries(data.metrics??{}))if(typeof value==='number'&&Number.isFinite(value))measurements[key]=value;
    const item={name,properties,measurements};
    for(const listener of listeners)listener(item);
    client?.trackEvent(item);
  },
  exception(error:unknown,props:Record<string,unknown>={}){
    let exception=error instanceof Error?error:new Error(String(error));
    // Messages can quote request content (e.g. a JSON parse error); keep only the type when content is off.
    if(!sendContent){const name=exception.name;exception=new Error('Message withheld (TELEMETRY_CONTENT=false).');exception.name=name;exception.stack=`${name}: ${exception.message}`;}
    client?.trackException({exception,properties:{...base,...Object.fromEntries(Object.entries(props).map(([k,v])=>[k,text(v)]))}});
  },
  async flush(){await client?.flush();}
};
