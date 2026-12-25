import { it, expect, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { Database, Tx, memberActor, ownerKey } from '../src/db.js';
import { MemoryService } from '../src/memory.js';
import { readView, rebuildViews } from '../src/views.js';
import { telemetry, type TelemetryItem } from '../src/telemetry.js';
import { ScriptedAI, context, extraction } from './helpers.js';

// Use the real transaction overlay, optimistic writes, and revision checks.
// The transport supplies a single in-memory partition without network access.
function fixture(){
  const actor=memberActor('synthetic-member'),vault=randomUUID(),self=randomUUID(),other=randomUUID();
  const db=Object.create(Database.prototype) as Database;
  const docs=new Map<string,any>();
  docs.set('vault',{id:'vault',vault_id:vault,owner_key:'family',active:true,revision:1,_etag:'1'});
  for(const id of [self,other])docs.set('entities_'+id,{kind:'entities',data:{id,kind:'person',name:id===self?'Alex':'Sam',aliases:[],member:true}});
  const query=vi.fn(({parameters}:any)=>{
    const kind=parameters[0].value;
    return {fetchAll:async()=>({resources:structuredClone([...docs.values()].filter(d=>d.kind===kind))})};
  });
  const batch=vi.fn(async(actions:any[])=>{
    if(actions[0].ifMatch!==docs.get('vault')._etag)return {code:412};
    for(const op of actions){
      if(op.operationType==='Delete')docs.delete(op.id);
      else if(op.operationType==='Patch')docs.get(op.id).data=structuredClone(op.resourceBody.operations[0].value);
      else docs.set(op.resourceBody.id,structuredClone(op.resourceBody));
    }
    docs.get('vault')._etag=randomUUID();
    return {code:200};
  });
  Object.assign(db,{container:{items:{batch,query}},batchSize:98,
    read:async(_:unknown,id:string)=>id===ownerKey(actor)?{vault_id:vault,self_id:self}:structuredClone(docs.get(id))});
  const ai=new ScriptedAI(),memory=new MemoryService(db,ai,'test');
  const embed=vi.spyOn(ai,'embed'),answer=vi.spyOn(ai,'answer');
  const remember=async(value:string)=>{
    ai.extractions.push(extraction(self,[{predicate:'preferred_color',value,quote:value,value_quote:value}]));
    return memory.remember(actor,value,context,randomUUID());
  };
  const lookup=async(q='What is my preferred color?',level=2,params={})=>
    memory.lookup(actor,q,level,params) as Promise<any>;
  return {actor,self,other,docs,db,query,batch,ai,memory,embed,answer,remember,lookup};
}

it('builds both layers in the same commit as claims and serves all levels without AI',async()=>{
  const {docs,remember,lookup,embed,answer,batch}=fixture();
  const saved=await remember('teal') as any;
  const ops=batch.mock.calls.at(-1)![0].map(op=>op.resourceBody?.id);
  expect(ops).toEqual(expect.arrayContaining(['vault','views_context','views_overview','claims_'+saved.claim_ids[0]]));
  for(const key of ['views_context','views_overview'])expect(docs.get(key).data.revision).toBe(docs.get('vault').revision);
  embed.mockClear();batch.mockClear();
  const overview=await lookup('overview',0);
  expect(overview.topics).toMatchObject([{count:1,predicates:['preferred_color']}]);
  for(const level of [0,1,2]){
    const result=await lookup(undefined,level);
    expect(result).toMatchObject({level,mode:'fast',used_claim_ids:saved.claim_ids,claims:[{value:'teal'}],evidence:[{source_id:saved.source_id,quote:'teal'}]});
  }
  expect(embed).not.toHaveBeenCalled();expect(answer).not.toHaveBeenCalled();expect(batch).not.toHaveBeenCalled();
});

it('reports a view rebuild only for the commit that stored it',async()=>{
  const {remember,batch}=fixture(),items:TelemetryItem[]=[],stop=telemetry.listen(item=>items.push(item));
  // Reject the first commit that carries rebuilt views; the transaction retries and stores them once.
  const store=batch.getMockImplementation()!;let rejected=false;
  batch.mockImplementation(async(actions:any[])=>{
    if(!rejected&&actions.some(op=>op.resourceBody?.id==='views_context')){rejected=true;return {code:412};}
    return store(actions);
  });
  try{await remember('teal');}finally{stop();}
  expect(rejected).toBe(true);
  expect(items.filter(i=>i.name==='view.rebuild')).toHaveLength(1);
});

it('repairs missing, stale or corrupted views and keeps the family subject scoped',async()=>{
  const {remember,lookup,docs,other,batch}=fixture();
  await remember('violet');
  docs.delete('views_context');docs.delete('views_overview');batch.mockClear();
  expect((await lookup()).claims[0].value).toBe('violet');
  expect(batch).toHaveBeenCalledTimes(1);
  docs.get('views_context').data.revision--;
  expect((await lookup()).mode).toBe('fast');
  docs.get('views_context').data.payload_gzip='broken';
  expect((await lookup()).mode).toBe('fast');
  expect(batch).toHaveBeenCalledTimes(3);
  expect((await lookup('color',2,{mode:'fast',subject_id:other})).claims).toEqual([]);
  await expect(lookup('color',2,{mode:'fast',subject_id:randomUUID()})).rejects.toMatchObject({code:'not_found'});
  await expect(lookup('color',2,{subject_id:other})).rejects.toMatchObject({code:'invalid_input'});
});

it('prevents stale answers and removes payloads after approval, correction and forgetting',async()=>{
  const {actor,remember,lookup,docs,self,memory,ai}=fixture();
  const original=await remember('magenta') as any;
  ai.extractions.push(extraction(self,[{predicate:'preferred_color',value:'navy',quote:'navy',value_quote:'navy',change:'correction',replaces:original.claim_ids}]));
  const edit=await memory.remember(actor,'navy',context,randomUUID()) as any;
  expect((await lookup()).claims).toMatchObject([{value:'magenta'}]);
  const updated=await memory.decide(actor,edit.proposal_id,'approve','Change it to navy') as any;
  expect((await lookup()).claims).toMatchObject([{value:'navy'}]);
  const proposal=await memory.proposeForget(actor,updated.claim_ids,'Forget my color');
  await memory.decide(actor,proposal.proposal_id,'approve','Forget my color');
  expect((await lookup('color',2,{mode:'fast'})).claims).toEqual([]);
  for(const key of ['views_context','views_overview']){
    const row=docs.get(key).data;
    expect(JSON.parse(gunzipSync(Buffer.from(row.payload_gzip,'base64')).toString())).toEqual([]);
  }
});

it('falls back for interpretation, as-of questions and ambiguous matches, and fails closed on missing evidence',async()=>{
  const {remember,lookup,memory,docs}=fixture();
  await remember('turquoise');
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  for(const q of ['What is my daughter’s preferred color?', 'How has my preferred color changed?', 'Unknown topic']){
    expect((await lookup(q)).answer).toBe('semantic');
  }
  expect((await lookup(undefined,2,{as_of:'2020-01-01'})).answer).toBe('semantic');
  expect((await lookup(undefined,2,{include_corrections:true})).answer).toBe('semantic');
  expect((await lookup(undefined,2,{mode:'answer'})).answer).toBe('semantic');
  for(const [key,value] of docs)if(value.kind==='sources')docs.delete(key);
  expect((await lookup()).answer).toBe('semantic');
  expect(slow).toHaveBeenCalledTimes(7);
  for(const mode of ['fast','keywords']){
    await expect(lookup('color',2,{mode})).rejects.toMatchObject({code:'store_integrity'});
  }
});

it('never accepts evidence that consists only of redactions as fast support',async()=>{
  const {remember,lookup,memory,docs}=fixture();
  await remember('amber');
  for(const value of docs.values())if(value.kind==='claim_evidence')Object.assign(value.data,{quote:'[forgotten]',value_quote:'[forgotten]'});
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  expect((await lookup()).answer).toBe('semantic');
  for(const mode of ['fast','keywords']){
    await expect(lookup('color',2,{mode})).rejects.toMatchObject({code:'store_integrity'});
  }
  expect(slow).toHaveBeenCalledTimes(1);
});

it('defers questions about a different or unrecognized subject to semantic recall',async()=>{
  const {actor,self,ai,memory,lookup}=fixture();
  ai.extractions.push(extraction(self,[{predicate:'preferred_assistant_name',value:'Dot',quote:'Dot',value_quote:'Dot'}]));
  await memory.remember(actor,'Dot',context,randomUUID());
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  expect((await lookup('What is my preferred assistant name?')).mode).toBe('fast');
  expect((await lookup('What is the preferred assistant name for Sam?')).answer).toBe('semantic');
  expect((await lookup('Sam preferred assistant name')).answer).toBe('semantic');
  expect((await lookup('What is my name?')).answer).toBe('semantic');
  expect((await lookup('What is my name?',2,{mode:'fast'})).claims).toMatchObject([{predicate:'preferred_assistant_name'}]);
  expect(slow).toHaveBeenCalledTimes(3);
});

it('answers birthday wordings from the view, including abbreviations and filler words',async()=>{
  const {actor,self,ai,memory,lookup}=fixture();
  ai.extractions.push(extraction(self,[{predicate:'birthday',value:'1991-05-21',quote:'1991-05-21',value_quote:'1991-05-21'}]));
  await memory.remember(actor,'1991-05-21',context,randomUUID());
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  for(const question of ['What is my DOB?','birthday','What is my date of birth?','What is my birthdate?'])
    expect(await lookup(question),question).toMatchObject({mode:'fast',claims:[{predicate:'date_of_birth',value:'1991-05-21'}]});
  expect(slow).not.toHaveBeenCalled();
});

it('does not answer from a value alone when the predicate is only filler words',async()=>{
  const {actor,self,ai,memory,lookup}=fixture();
  ai.extractions.push(extraction(self,[{predicate:'use',value:'Rust',quote:'Rust',value_quote:'Rust'}]));
  await memory.remember(actor,'Rust',context,randomUUID());
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  expect(await lookup('Rust')).toMatchObject({answer:'semantic'});
  expect(slow).toHaveBeenCalledOnce();
});

it('never counts a claim value toward automatic question coverage',async()=>{
  const {actor,self,ai,memory,lookup}=fixture();
  ai.extractions.push(extraction(self,[{predicate:'preferred_assistant_name',value:'Sam',quote:'Sam',value_quote:'Sam'}]));
  await memory.remember(actor,'Sam',context,randomUUID());
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  expect((await lookup('What is my preferred assistant name?')).mode).toBe('fast');
  expect((await lookup('Sam preferred assistant name')).answer).toBe('semantic');
  expect((await lookup('Sam preferred assistant name',2,{mode:'fast'})).claims).toMatchObject([{value:'Sam'}]);
  expect(slow).toHaveBeenCalledTimes(1);
});

it('does not infer laptop use from an inquiry, but still finds the question on request',async()=>{
  const {actor,self,ai,memory,lookup}=fixture();
  const save=async(predicate:string,value:string)=>{
    ai.extractions.push(extraction(self,[{predicate,value,quote:value,value_quote:value}]));
    return memory.remember(actor,value,context,randomUUID());
  };
  await save('laptop_question','Asked whether to buy a ThinkPad laptop');
  const question='What laptop do I use?';
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({missing_information:[question]} as any);
  expect((await lookup(question)).missing_information).toEqual([question]);
  expect((await lookup('laptop question')).claims).toMatchObject([{predicate:'laptop_question'}]);
  expect((await lookup(question,2,{mode:'fast'})).claims).toMatchObject([{predicate:'laptop_question'}]);
  await save('laptop_model','ExampleBook');
  expect((await lookup(question)).claims).toMatchObject([{predicate:'laptop_model'}]);
  expect(slow).toHaveBeenCalledTimes(1);
});

it('replaces oversized views with an explicit fallback marker',async()=>{
  const tx={revision:2,find:async()=>Array.from({length:2001},()=>({})),put:vi.fn(),afterCommit:[],get:async()=>({version:2,revision:2,overflow:true})} as unknown as Tx;
  expect(await rebuildViews(tx)).toBeUndefined();
  expect(tx.put).toHaveBeenCalledTimes(2);
  expect(await readView(tx,'context')).toBeUndefined();
  expect(tx.put).toHaveBeenCalledTimes(2);
});

it('retries a cold build on an ETag race and never returns the pre-change result',async()=>{
  const {remember,docs,lookup,batch}=fixture();
  await remember('bronze');
  docs.delete('views_context');
  batch.mockImplementationOnce(async()=>{
    const head=docs.get('vault');
    head.revision++;
    head._etag='raced';
    for(const [key,doc] of docs)if(doc.kind==='claims')docs.delete(key);
    return {code:412};
  });
  const result=await lookup('color',2,{mode:'fast'});
  expect(result.claims).toEqual([]);
  expect(JSON.stringify(result)).not.toContain('bronze');
  expect(docs.get('views_context').data.revision).toBe(docs.get('vault').revision);
});

it('recovers when another worker finishes a journal between reading its head and body',async()=>{
  const db=Object.create(Database.prototype) as Database;
  const head={id:'vault',vault_id:'v',active:true,revision:2,owner_key:'family',_etag:'latest'};
  db.read=vi.fn().mockResolvedValueOnce({...head,_etag:'earlier',maintenance:{job_id:'pending'}})
    .mockResolvedValueOnce(undefined).mockResolvedValue(head);
  expect(await db.recover('v')).toEqual(head);
});

it('drops derived payloads before rejecting a valid large journal',async()=>{
  const {actor,db,docs}=fixture();let dropped:boolean|undefined;
  await db.withVault(actor,true,async tx=>{
    // view.rebuild reads this after the commit to report overflow instead of usable levels.
    tx.afterCommit.push(()=>{dropped=tx.viewsDropped;});
    // The primary part fits the journal on its own, but the two extra
    // incompressible payloads would push it over the envelope.
    for(let i=0;i<2;i++){
      await tx.put('sources',String(i),{text:randomBytes(510000).toString('base64')});
      await tx.put('views',i?'context':'overview',{payload_gzip:randomBytes(240000).toString('base64')});
    }
  });
  expect(docs.get('vault').maintenance).toBeUndefined();
  expect(docs.get('sources_0').data.text.length).toBeGreaterThan(500000);
  for(const id of ['context','overview'])expect(docs.get('views_'+id).data).toEqual({id,revision:1});
  expect(dropped).toBe(true);
});

it('routes collective and second-person questions to semantic recall',async()=>{
  const {remember,lookup,memory}=fixture();
  await remember('teal');
  const slow=vi.spyOn(memory,'recall').mockResolvedValue({answer:'semantic'} as any);
  for(const question of ['What is our preferred color?','What preferred color do you have?'])expect((await lookup(question)).answer,question).toBe('semantic');
  expect((await lookup('What is my preferred color?')).mode).toBe('fast');
  expect(slow).toHaveBeenCalledTimes(2);
});
