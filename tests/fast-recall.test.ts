import { it,expect,vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcp } from '../src/app.js';
import { Database,Tx,fieldId } from '../src/db.js';
import { MemoryService } from '../src/memory.js';
import { FormService } from '../src/forms.js';
import { context,ScriptedAI } from './helpers.js';

async function fixture(){
  const actor={issuer:'family-token',subject:'test',clientId:'test'};
  const db=Object.create(Database.prototype) as Database;
  // Exercise real Tx filters and pending writes without a live Cosmos account.
  const query=vi.fn(()=>({fetchAll:async()=>({resources:[]})}));
  Object.assign(db,{container:{items:{query}},read:async()=>undefined});
  const tx=new Tx(db,{id:'vault',vault_id:randomUUID(),owner_key:'family',revision:0,active:true});
  const self=randomUUID(),other=randomUUID();
  tx.self=self;
  await tx.put('entities',self,{name:'Alex',kind:'person'});
  await tx.put('entities',other,{name:'Sam',kind:'person'});
  db.withVault=async(_actor,_write,run)=>run(tx);
  const ai=new ScriptedAI(),memory=new MemoryService(db,ai,'v1'),forms=new FormService(memory);
  const embed=vi.spyOn(ai,'embed'),answer=vi.spyOn(ai,'answer');
  const server=createMcp(actor,memory,forms);
  const client=new Client({name:'test',version:'1'});
  const [local,remote]=InMemoryTransport.createLinkedPair();
  await server.connect(remote);await client.connect(local);
  const call=async(name:string,args:Record<string,unknown>)=>{
    const result=await client.callTool({name,arguments:args});
    if(result.isError)throw Error(JSON.stringify(result.content));
    return result.structuredContent as any;
  };
  const close=async()=>{
    await client.close();await server.close();
    expect(embed).not.toHaveBeenCalled();expect(answer).not.toHaveBeenCalled();
  };
  return {actor,tx,forms,memory,self,other,call,close,query,ai};
}

it('recalls exact finalized answers, preserving negative and zero values and excluding drafts, unrelated subjects and removed fields',async()=>{
  const {tx,self,other,call,close,memory,query}=await fixture();
  try{
    const ids=[randomUUID(),randomUUID(),randomUUID()];
    for(const [index,id] of ids.entries()){
      await tx.put('form_sessions',id,{subject_id:index===1?other:self,title:'Intake',status:index===2?'draft':'finalized',checkpoint_at:context.occurred_at});
      for(const [label,value] of [['Smoker',false],['Pain score',0],['Notes',''],['Symptoms',['A','B']]] as const){
        await tx.put('form_fields',fieldId(id,label),{session_id:id,field_key:label,label,value,observed_at:context.occurred_at});
      }
    }
    const history=(history={})=>call('get_form',{history});
    const result=await history({labels:['SMOK','score']});
    expect(result.sessions.map((s:any)=>s.id)).toEqual([ids[0]]);
    expect(result.fields.map((f:any)=>f.value)).toEqual([false,0]);
    expect(JSON.stringify(query.mock.calls)).toContain('CONTAINS(c.data.label,@p');
    expect((await history({subject_id:other})).sessions[0].id).toBe(ids[1]);
    expect((await history({limit:1})).truncated).toBe(true);
    expect((await history()).fields.map((f:any)=>f.value)).toEqual([false,0,'',['A','B']]);
    await memory.removeFields(tx,[{session_id:ids[0]!,field_key:'Pain score'}]);
    expect((await history({labels:['score']})).fields).toEqual([]);
    expect((await call('get_form',{session_id:ids[2]})).session.status).toBe('draft');
    await expect(call('get_form',{session_id:ids[2],history:{}})).rejects.toThrow('invalid_input');
    await expect(call('get_form',{})).rejects.toThrow('invalid_input');
    await expect(history({subject_id:randomUUID()})).rejects.toThrow('not_found');
  }finally{await close();}
});

it('reads the last reviewed field after a correction and fresh checkpoint even when extraction yields no general claims',async()=>{
  const {actor,tx,call,close,forms,ai}=await fixture();
  try{
    const {session_id}=await call('start_form',{title:'Clinic',page_origin:'https://clinic.example'});
    const field_key=randomUUID(),device_id=randomUUID();
    const events=['old','new'].map((value,sequence)=>({field_key,device_id,sequence,value,
      label:'Notes',event_id:randomUUID(),input_type:'text',observed_at:context.occurred_at,origin:'agent'}));
    await call('record_form_fields',{session_id,events});
    expect((await call('get_form',{history:{}})).fields).toEqual([]);
    const key=randomUUID();
    expect(await forms.finalize(actor,session_id,context,key)).toMatchObject({status:'awaiting_final_snapshot'});
    await tx.set('form_sessions',session_id,{checkpoint_at:new Date().toISOString(),checkpoint_revision:2});
    ai.extractions.push({clarification:null,claims:[],entities:[]});
    expect(await forms.finalize(actor,session_id,context,key)).toMatchObject({status:'saved',claim_ids:[]});
    expect((await call('get_form',{history:{}})).fields).toMatchObject([{value:'new',session_id,field_key}]);
  }finally{await close();}
});

it('retains the removal event but omits detached rows from finalization, current fields and history',async()=>{
  const {actor,tx,call,close,forms,ai}=await fixture();
  try{
    const {session_id}=await call('start_form',{title:'Rows',page_origin:'https://forms.example'});
    const device_id=randomUUID(),first=randomUUID(),second=randomUUID();
    const events=[{field_key:first,value:'Removed answer'},{field_key:second,value:'Keep answer'},
      {field_key:first,value:null,removed:true}].map((entry,sequence)=>({...entry,sequence,device_id,
      event_id:randomUUID(),label:'Item',input_type:'text',observed_at:context.occurred_at,origin:'agent'}));
    await call('record_form_fields',{session_id,events});
    expect((await call('get_form',{session_id})).fields).toMatchObject([{field_key:second,value:'Keep answer'}]);
    expect(await tx.find('form_revisions',{where:{field_key:first}})).toHaveLength(2);
    const key=randomUUID();
    await forms.finalize(actor,session_id,context,key);
    await tx.set('form_sessions',session_id,{checkpoint_at:new Date().toISOString(),checkpoint_revision:3});
    ai.extractions.push({clarification:null,entities:[],claims:[]});
    await forms.finalize(actor,session_id,context,key);
    const [source]=await tx.find('sources');
    expect(source.text).toContain('Keep answer');
    expect(source.text).not.toContain(first);
    expect((await call('get_form',{history:{}})).fields).toMatchObject([{field_key:second,value:'Keep answer'}]);
  }finally{await close();}
});

it('returns ranked keyword evidence scoped to the member, domain, dates and status without sending anything to an AI',async()=>{
  const {tx,self,other,call,close}=await fixture();
  try{
    const source_id=randomUUID();
    await tx.put('sources',source_id,{kind:'statement',text:'private context',redacted:false});
    for(const [n,overrides] of [{},{search_tokens:['pain']},{subject_id:other},{status:'corrected'},{domain:'other'},{valid_to:'2019-01-01'}].entries()){
      const id=randomUUID();
      await tx.put('claims',id,{subject_id:self,predicate:'pain_score',status:'active',value:n,domain:'health',
        search_tokens:['pain','score'],search_text:'private index',...overrides});
      await tx.put('claim_evidence',randomUUID(),{source_id,claim_id:id,quote:'score '+n,relation:'supports'});
    }
    const args={mode:'keywords',question:'Pain SCORE',domain:'health',as_of:'2026-01-01'};
    const result=await call('recall',{...args,limit:1});
    expect(result.claims).toMatchObject([{value:0}]);
    expect(result.truncated).toBe(true);
    expect(result.evidence).toMatchObject([{source_id,quote:'score 0'}]);
    expect(JSON.stringify(result)).not.toContain('private');
    expect((await call('recall',args)).claims.map((c:any)=>c.value)).toEqual([0,1]);
    expect((await call('recall',{...args,subject_id:other})).claims).toMatchObject([{value:2}]);
    await expect(call('recall',{question:'test',subject_id:other})).rejects.toThrow('invalid_input');
    expect((await call('recall',{...args,question:'nomatch'})).claims).toEqual([]);
  }finally{await close();}
});
