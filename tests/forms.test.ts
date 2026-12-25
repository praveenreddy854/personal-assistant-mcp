import { beforeAll,afterAll,beforeEach,afterEach,it,expect } from 'vitest';
import type { Database } from '../src/db.js';
import { randomUUID } from 'node:crypto';
import { context,extraction,fixture,setupDatabase,rows } from './helpers.js';
import { fieldId } from '../src/db.js';
import type { Field } from '../src/models.js';
import { ReceiptSchema,reapplyDeletionReceipt } from '../src/restore.js';
let admin:Database,f:Awaited<ReturnType<typeof fixture>>;
beforeAll(async()=>{admin=await setupDatabase();});afterAll(async()=>{await admin.close();});
beforeEach(async()=>{f=await fixture(admin);});afterEach(async()=>{await f.db.close();});
function event(value:unknown,sequence=1,label='Full name'):Field{return {event_id:randomUUID(),device_id:'00000000-0000-4000-8000-000000000002',sequence,field_key:'00000000-0000-4000-8000-000000000001',label,value:value as any,input_type:'text',observed_at:'2026-11-14T20:00:00Z',page_path:'/intake',origin:'user'};}
async function paired(){const session=await f.forms.start(f.actor,'Medical intake','https://forms.example');const pair=await f.forms.pair(session.pairing_code,'https://forms.example');return {...session,...pair};}
it('pairs one exact origin once; a capture token cannot access another session',async()=>{
  const session=await f.forms.start(f.actor,'Intake','https://forms.example');
  await expect(f.forms.pair(session.pairing_code,'https://other.example')).rejects.toMatchObject({code:'wrong_origin'});
  const pair=await f.forms.pair(session.pairing_code,'https://forms.example');
  await expect(f.forms.pair(session.pairing_code,'https://forms.example')).rejects.toMatchObject({code:'invalid_capture_secret'});
  const other=await fixture(admin);try{await expect(other.forms.get(other.actor,session.session_id)).rejects.toMatchObject({code:'not_found'});}finally{await other.db.close();}
  expect((await f.forms.status(pair.capture_token)).session_id).toBe(session.session_id);
});
it('saves unfinished drafts, preserves revisions and prevents out-of-order overwrite',async()=>{
  const session=await paired(),first=event('Alex');
  await f.forms.capture(session.capture_token,{events:[first]});
  expect((await f.forms.capture(session.capture_token,{events:[first]})).accepted).toBe(0);
  await expect(f.forms.capture(session.capture_token,{events:[{...first,value:'Mallory'}]})).rejects.toMatchObject({code:'event_conflict'});
  await f.forms.capture(session.capture_token,{events:[event('Alexandra',2)]});
  await expect(f.forms.capture(session.capture_token,{events:[event('Old',1)]})).rejects.toMatchObject({code:'out_of_order'});
  const stored=await f.forms.get(f.actor,session.session_id);
  expect(stored.session.status).toBe('draft');expect(stored.fields[0].value).toBe('Alexandra');
  expect(f.ai.extractCalls).toBe(0);
  expect((await rows(f,'claims')).length).toBe(0);
});
it('requires a fresh final snapshot and completion promotes source-grounded fields without submission',async()=>{
  const session=await paired();await f.forms.capture(session.capture_token,{events:[event('Alex')]});
  expect((await f.forms.finalize(f.actor,session.session_id,context,randomUUID()) as any).status).toBe('awaiting_final_snapshot');
  const status=await f.forms.status(session.capture_token);
  await expect(f.forms.checkpoint(session.capture_token,status.snapshot_challenge,1)).rejects.toMatchObject({code:'pending_capture'});
  await f.forms.checkpoint(session.capture_token,status.snapshot_challenge,0);
  const form=await f.forms.get(f.actor,session.session_id);
  f.ai.extractions.push(extraction(f.vault,[{predicate:'name',value:'Alex',quote:'Full name [00000000-0000-4000-8000-000000000001]: "Alex"',value_quote:'Alex'}]));
  const saved=await f.forms.finalize(f.actor,session.session_id,context,randomUUID()) as any;
  expect(saved.status).toBe('saved');expect(saved.claim_ids).toHaveLength(1);
  expect((await f.forms.get(f.actor,session.session_id)).session).toMatchObject({status:'finalized',submission_status:'unknown'});
  expect(form.fields).toHaveLength(1);
  expect((await rows(f,'claim_evidence'))[0].field_keys).toEqual(['00000000-0000-4000-8000-000000000001']);
});
it('a late field edit invalidates the final checkpoint',async()=>{
  const session=await paired();await f.forms.capture(session.capture_token,{events:[event('Alex')]});
  await f.forms.finalize(f.actor,session.session_id,context,randomUUID());
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  await f.forms.capture(session.capture_token,{events:[event('Alexandra',2)]});
  expect((await f.forms.finalize(f.actor,session.session_id,context,randomUUID()) as any).status).toBe('awaiting_final_snapshot');
});
it('form finalization does not bypass existing-fact approval; further edits invalidate that proposal',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'name',value:'Alex',quote:'Name Alex',value_quote:'Alex'}]));
  const original=await f.memory.remember(f.actor,'Name Alex',context,randomUUID()) as any;
  const session=await paired();await f.forms.capture(session.capture_token,{events:[event('Alexandra')]});
  await f.forms.finalize(f.actor,session.session_id,context,randomUUID());
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[{predicate:'name',value:'Alexandra',quote:'Full name [00000000-0000-4000-8000-000000000001]: "Alexandra"',value_quote:'Alexandra',change:'correction',replaces:original.claim_ids}]));
  const pending=await f.forms.finalize(f.actor,session.session_id,context,randomUUID()) as any;
  expect(pending.status).toBe('approval_required');
  await f.forms.capture(session.capture_token,{events:[event('Alexis',2)]});
  await expect(f.memory.decide(f.actor,pending.proposal_id,'approve','Use Alexandra')).rejects.toMatchObject({code:'stale_form'});
});
it.each([
  {label:'Date of birth'},
  {label:'Personal details – Date of birth',leaf_label:'Date of birth'},
  {label:'Personal details – Date of birth'}
])('forgetting purges recognized draft-field revisions and blocks replay for $label',async labels=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'date_of_birth',value:'May 12',quote:'Birthday May 12',value_quote:'May 12'}]));
  const original=await f.memory.remember(f.actor,'Birthday May 12',context,randomUUID()) as any;
  const session=await paired(),birth={...event('May 12'),...labels};
  await f.forms.capture(session.capture_token,{events:[birth]});
  const pending=await f.memory.proposeForget(f.actor,original.claim_ids,'Forget birthday');
  await f.memory.decide(f.actor,pending.proposal_id,'approve','Forget birthday');
  expect((await f.forms.get(f.actor,session.session_id)).fields).toHaveLength(0);
  expect((await f.forms.status(session.capture_token)).forgotten_field_keys).toEqual([birth.field_key]);
  await expect(f.forms.capture(session.capture_token,{events:[birth]})).rejects.toMatchObject({code:'forgotten_field'});
  expect((await rows(f,'form_revisions')).length).toBe(0);
});
it('removes the whole coded answer while preserving unrelated evidence in a shared form source',async()=>{
  const session=await paired(),key=randomUUID();
  const choice={...event('PEN',1,'Allergy'),display:'Penicillin'};
  const other={...event('English',2,'Language'),field_key:randomUUID()};
  await f.forms.capture(session.capture_token,{events:[choice,other]});
  await f.forms.finalize(f.actor,session.session_id,context,key);
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[
    {predicate:'allergy',value:'Penicillin',quote:'Penicillin',value_quote:'Penicillin'},
    {predicate:'language',value:'English',quote:'English',value_quote:'English'}
  ]));
  const saved=await f.forms.finalize(f.actor,session.session_id,context,key) as any;
  expect(saved.status).toBe('saved');
  const [source]=await rows(f,'sources');
  expect(source.text).toContain('"PEN"');
  expect(source.text).toContain('"Penicillin"');
  const proposal=await f.memory.proposeForget(f.actor,[saved.claim_ids[0]],'Forget allergy');
  await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget allergy');
  const [remaining]=await rows(f,'sources');
  expect(remaining.text).toContain('English');
  expect(remaining.text).not.toMatch(/PEN|Penicillin/);
  expect(await rows(f,'claim_evidence')).toMatchObject([{quote:'English'}]);
  expect(await rows(f,'form_fields')).toMatchObject([{value:'English'}]);
  expect(await rows(f,'form_revisions')).toMatchObject([{value:'English'}]);
});

it('forgets every claim whose only support was the redacted form answer',async()=>{
  const session=await paired(),key=randomUUID();
  const conditions=event('asthma, diabetes',1,'Conditions'),other={...event('English',2,'Language'),field_key:randomUUID()};
  await f.forms.capture(session.capture_token,{events:[conditions,other]});
  await f.forms.finalize(f.actor,session.session_id,context,key);
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[
    {predicate:'condition',value:'asthma',quote:'asthma, diabetes',value_quote:'asthma'},
    {predicate:'condition',value:'diabetes',quote:'asthma, diabetes',value_quote:'diabetes'},
    {predicate:'language',value:'English',quote:'English',value_quote:'English'}
  ]));
  const saved=await f.forms.finalize(f.actor,session.session_id,context,key) as any;
  const proposal=await f.memory.proposeForget(f.actor,[saved.claim_ids[0]],'Forget asthma') as any;
  expect(proposal.preview.claims.map((c:any)=>c.value).sort()).toEqual(['asthma','diabetes']);
  await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget asthma');
  expect((await rows(f,'claims')).map(c=>c.value)).toEqual(['English']);
  expect(await rows(f,'claim_evidence')).toMatchObject([{quote:'English'}]);
  expect((await rows(f,'sources'))[0].text).not.toMatch(/asthma|diabetes/);
});
it('rejects every new key of a forgotten repeated-field group, but still accepts removals',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'medication',value:'Aspirin',quote:'Aspirin',value_quote:'Aspirin'}]));
  const saved=await f.memory.remember(f.actor,'Aspirin',context,randomUUID()) as any;
  const session=await paired(),group='a'.repeat(64);
  const row=(value:unknown,sequence:number)=>({...event(value,sequence,'Medication'),field_key:randomUUID(),field_group:group});
  await f.forms.capture(session.capture_token,{events:[row('Aspirin',1),row('Ibuprofen',2)]});
  const pending=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget medication');
  await f.memory.decide(f.actor,pending.proposal_id,'approve','Forget medication');
  expect((await f.forms.status(session.capture_token)).forgotten_field_groups).toEqual([group]);
  // A remounted or reordered row cannot be told apart from the forgotten one.
  await expect(f.forms.capture(session.capture_token,{events:[row('Aspirin',3)]})).rejects.toMatchObject({code:'forgotten_field'});
  expect((await f.forms.capture(session.capture_token,{events:[{...row(null,4),removed:true}]})).accepted).toBe(1);
  expect((await f.forms.get(f.actor,session.session_id)).fields).toEqual([]);
});

it('forgets a claim when its remaining support is erased in a second form',async()=>{
  const conditions=async(value:string,claims:any[])=>{
    const session=await paired(),key=randomUUID();
    await f.forms.capture(session.capture_token,{events:[event(value,1,'Conditions'),{...event('English',2,'Language'),field_key:randomUUID()}]});
    await f.forms.finalize(f.actor,session.session_id,context,key);
    await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
    f.ai.extractions.push(extraction(f.vault,[...claims.map(c=>({quote:value,value_quote:c.value,...c})),{predicate:'language',value:'English',quote:'English',value_quote:'English'}]));
    return (await f.forms.finalize(f.actor,session.session_id,context,key) as any).claim_ids as string[];
  };
  const [asthma]=await conditions('asthma, diabetes',[{predicate:'respiratory_condition',value:'asthma'},{predicate:'condition',value:'diabetes'}]);
  const [diabetes,eczema]=await conditions('diabetes, eczema',[{predicate:'condition',value:'diabetes'},{predicate:'skin_condition',value:'eczema'}]);
  const first=await f.memory.proposeForget(f.actor,[asthma!],'Forget asthma') as any;
  expect(first.preview.claims.map((c:any)=>c.value)).toEqual(['asthma']);
  await f.memory.decide(f.actor,first.proposal_id,'approve','Forget asthma');
  const second=await f.memory.proposeForget(f.actor,[eczema!],'Forget eczema') as any;
  expect(second.preview.claims).toEqual(expect.arrayContaining([expect.objectContaining({id:diabetes,loses_only_support:true})]));
  await f.memory.decide(f.actor,second.proposal_id,'approve','Forget eczema');
  expect((await rows(f,'claims')).map(c=>c.value)).toEqual(['English']);
});
it('keeps a forgotten row group through agent updates and receipt replay',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'medication',value:'Aspirin',quote:'Aspirin',value_quote:'Aspirin'}]));
  const saved=await f.memory.remember(f.actor,'Aspirin',context,randomUUID()) as any;
  const session=await paired(),group='b'.repeat(64),captured={...event('Aspirin',1,'Medication'),field_group:group};
  await f.forms.capture(session.capture_token,{events:[captured]});
  // An agent correction reuses the captured key without the browser-only group.
  await f.forms.captureFromAgent(f.actor,session.session_id,{events:[{...event('Aspirin 81 mg',2,'Medication'),origin:'agent'}]});
  const pending=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget medication');
  const result=await f.memory.decide(f.actor,pending.proposal_id,'approve','Forget medication') as any;
  const tombstones=async()=>(await rows(f,'field_tombstones')).map(t=>t.field_group);
  expect(await tombstones()).toEqual([group]);
  await reapplyDeletionReceipt(f.db,ReceiptSchema.parse((await rows(f,'deletion_receipts',{where:{id:result.receipt_id}}))[0]));
  expect(await tombstones()).toEqual([group]);
});
it('rejects an agent update without a group for a surviving row in a forgotten group',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'medication',value:'Aspirin',quote:'Aspirin',value_quote:'Aspirin'}]));
  const saved=await f.memory.remember(f.actor,'Aspirin',context,randomUUID()) as any;
  const session=await paired(),group='c'.repeat(64),survivor={...event('Ibuprofen',2,'Other medicine'),field_key:randomUUID(),field_group:group};
  await f.forms.capture(session.capture_token,{events:[{...event('Aspirin',1,'Medication'),field_group:group},survivor]});
  const pending=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget medication');
  await f.memory.decide(f.actor,pending.proposal_id,'approve','Forget medication');
  expect((await f.forms.get(f.actor,session.session_id)).fields.map(x=>x.value)).toEqual(['Ibuprofen']);
  const {field_group:_,...update}={...survivor,event_id:randomUUID(),sequence:3,value:'Aspirin',origin:'agent' as const};
  await expect(f.forms.captureFromAgent(f.actor,session.session_id,{events:[update]})).rejects.toMatchObject({code:'forgotten_field'});
});
it('redacts a finalized answer matched only by its label, and forgets claims it alone supported',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'date_of_birth',value:'May 12',quote:'Birthday May 12',value_quote:'May 12'}]));
  const original=await f.memory.remember(f.actor,'Birthday May 12',context,randomUUID()) as any;
  const session=await paired(),key=randomUUID();
  const birth={...event('05-12',1,'Personal details – Date of birth'),leaf_label:'Date of birth',display:'May 12'};
  await f.forms.capture(session.capture_token,{events:[birth,{...event('English',2,'Language'),field_key:randomUUID()}]});
  await f.forms.finalize(f.actor,session.session_id,context,key);
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[
    {predicate:'birth_month',value:'May',quote:'May 12',value_quote:'May'},
    {predicate:'language',value:'English',quote:'English',value_quote:'English'}
  ]));
  const saved=await f.forms.finalize(f.actor,session.session_id,context,key) as any;
  expect((await rows(f,'sources',{where:{form_session_id:session.session_id}}))[0].text).toContain('"05-12"');
  const proposal=await f.memory.proposeForget(f.actor,original.claim_ids,'Forget birthday') as any;
  expect(proposal.preview.fields_including_revisions).toMatchObject([{field_key:birth.field_key}]);
  expect(proposal.preview.claims).toEqual(expect.arrayContaining([expect.objectContaining({id:saved.claim_ids[0],loses_only_support:true})]));
  await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget birthday');
  const [form]=await rows(f,'sources',{where:{form_session_id:session.session_id}});
  expect(form.text).toContain('English');
  expect(form.text).not.toMatch(/05-12|May/);
  expect((await rows(f,'claims')).map(c=>c.value)).toEqual(['English']);
});
it('replays a forgotten field group from the receipt when the backup predates its capture',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'medication',value:'Aspirin',quote:'Aspirin',value_quote:'Aspirin'}]));
  const saved=await f.memory.remember(f.actor,'Aspirin',context,randomUUID()) as any;
  const session=await paired(),group='d'.repeat(64),field={...event('Aspirin',1,'Medication'),field_group:group};
  await f.forms.capture(session.capture_token,{events:[field]});
  const pending=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget medication');
  const result=await f.memory.decide(f.actor,pending.proposal_id,'approve','Forget medication') as any;
  const receipt=ReceiptSchema.parse((await rows(f,'deletion_receipts',{where:{id:result.receipt_id}}))[0]);
  // A restored backup taken before this capture has neither the field nor its tombstone.
  await f.db.withVault(f.actor,true,async tx=>{for(const row of await tx.find('field_tombstones'))await tx.remove('field_tombstones',row.id);});
  await reapplyDeletionReceipt(f.db,receipt);
  expect((await rows(f,'field_tombstones')).map(t=>[t.field_key,t.field_group])).toEqual([[field.field_key,group]]);
});
it('redacts a finalized form answer on replay even when the backup predates the forgotten claim',async()=>{
  const session=await paired(),key=randomUUID();
  const birth={...event('05-12',1,'Date of birth'),display:'May 12'};
  await f.forms.capture(session.capture_token,{events:[birth,{...event('English',2,'Language'),field_key:randomUUID()}]});
  await f.forms.finalize(f.actor,session.session_id,context,key);
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[{predicate:'language',value:'English',quote:'English',value_quote:'English'}]));
  await f.forms.finalize(f.actor,session.session_id,context,key);
  const backup=await f.db.container.items.query<any>({query:"SELECT * FROM c WHERE c.vault_id=@vault AND ARRAY_CONTAINS(@kinds,c.kind)",parameters:[{name:'@vault',value:f.vault},{name:'@kinds',value:['sources','form_fields','form_revisions']}]},{partitionKey:f.vault}).fetchAll();
  f.ai.extractions.push(extraction(f.vault,[{predicate:'date_of_birth',value:'May 12',quote:'Birthday May 12',value_quote:'May 12'}]));
  const saved=await f.memory.remember(f.actor,'Birthday May 12',context,randomUUID()) as any;
  const proposal=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget birthday');
  const result=await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget birthday') as any;
  const form=async()=>(await rows(f,'sources',{where:{form_session_id:session.session_id}}))[0].text as string;
  expect(await form()).not.toMatch(/05-12|May 12/);
  for(const row of backup.resources){const { _rid,_self,_etag,_attachments,_ts,...document}=row;await f.db.container.items.upsert(document);}
  expect(await form()).toContain('05-12');
  await reapplyDeletionReceipt(f.db,ReceiptSchema.parse((await rows(f,'deletion_receipts',{where:{id:result.receipt_id}}))[0]));
  expect(await form()).not.toMatch(/05-12|May 12/);
  expect(await form()).toContain('English');
});
it('forgets claims whose only evidence loses a forgotten entity name',async()=>{
  f.ai.extractions.push(extraction(f.vault,[
    {subject_ref:'friend',predicate:'name',value:'Alex',quote:'My friend is Alex.',value_quote:'Alex'},
    {subject_ref:'friend',predicate:'biography',value:'Alex is an engineer',quote:'Alex is an engineer',value_quote:'Alex is an engineer'}
  ],[{ref:'friend',existing_id:null,kind:'person',name:'Alex',aliases:[]}]));
  const saved=await f.memory.remember(f.actor,'My friend is Alex. Alex is an engineer.',context,randomUUID()) as any;
  const proposal=await f.memory.proposeForget(f.actor,[saved.claim_ids[0]],'Forget Alex') as any;
  expect(proposal.preview.claims).toEqual(expect.arrayContaining([expect.objectContaining({id:saved.claim_ids[1],loses_only_support:true})]));
  await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget Alex');
  expect(await rows(f,'claims')).toEqual([]);
});
it('removes a restored claim whose only restored support is a replayed form redaction',async()=>{
  const session=await paired(),key=randomUUID(),birth={...event('05-12',1,'Date of birth'),display:'May 12'};
  await f.forms.capture(session.capture_token,{events:[birth]});
  await f.forms.finalize(f.actor,session.session_id,context,key);
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[{predicate:'birth_month',value:'May',quote:'May 12',value_quote:'May'}]));
  const [month]=(await f.forms.finalize(f.actor,session.session_id,context,key) as any).claim_ids;
  const kinds=['sources','claims','claim_evidence','form_fields','form_revisions'];
  const documents=async()=>(await f.db.container.items.query<any>({query:"SELECT * FROM c WHERE c.vault_id=@vault AND ARRAY_CONTAINS(@kinds,c.kind)",parameters:[{name:'@vault',value:f.vault},{name:'@kinds',value:kinds}]},{partitionKey:f.vault}).fetchAll()).resources;
  const backup=await documents();
  // Independent support added after the backup keeps the month through the original forget.
  f.ai.extractions.push(extraction(f.vault,[{predicate:'birth_month',value:'May',quote:'Born in May',value_quote:'May'}]));
  await f.memory.remember(f.actor,'Born in May',context,randomUUID());
  f.ai.extractions.push(extraction(f.vault,[{predicate:'date_of_birth',value:'May 12',quote:'Birthday May 12',value_quote:'May 12'}]));
  const saved=await f.memory.remember(f.actor,'Birthday May 12',context,randomUUID()) as any;
  const proposal=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget birthday');
  const result=await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget birthday') as any;
  expect((await rows(f,'claims')).map(c=>c.id)).toEqual([month]);
  for(const row of await documents())await f.db.container.item(row.id,f.vault).delete();
  for(const row of backup){const { _rid,_self,_etag,_attachments,_ts,...document}=row;await f.db.container.items.upsert(document);}
  const receipt=ReceiptSchema.parse((await rows(f,'deletion_receipts',{where:{id:result.receipt_id}}))[0]);
  await reapplyDeletionReceipt(f.db,receipt);
  expect(await rows(f,'claims')).toEqual([]);
  await reapplyDeletionReceipt(f.db,receipt);
  expect(await rows(f,'claims')).toEqual([]);
});
it('supports re-pairing an unfinished form and revokes the previous capture token',async()=>{
  const session=await paired(),again=await f.forms.pairAgain(f.actor,session.session_id);
  const pair=await f.forms.pair(again.pairing_code,'https://forms.example');
  await expect(f.forms.status(session.capture_token)).rejects.toMatchObject({code:'invalid_capture_secret'});
  expect((await f.forms.status(pair.capture_token)).session_id).toBe(session.session_id);
});
it('can discard an unclassified draft only after scoped chat approval',async()=>{
  const session=await paired();await f.forms.capture(session.capture_token,{events:[event('A contextual application answer')]});
  const proposed=await f.memory.proposeDiscardForm(f.actor,session.session_id,'Forget this draft form');
  expect((await f.forms.get(f.actor,session.session_id)).fields).toHaveLength(1);
  await f.memory.decide(f.actor,proposed.proposal_id,'approve','Forget this entire draft form');
  await expect(f.forms.get(f.actor,session.session_id)).rejects.toMatchObject({code:'not_found'});
  expect((await rows(f,'form_revisions')).length).toBe(0);
});

it('revokes single-owner capture immediately and fences a prepared source across re-pairing',async()=>{
  const session=await paired(),id=session.session_id;
  await f.forms.capture(session.capture_token,{events:[event('Alex')]});
  await f.forms.finalize(f.actor,id,context,randomUUID());
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  const revision=(await f.forms.get(f.actor,id)).session.revision;
  const again=await f.forms.pairAgain(f.actor,id);
  await expect(f.forms.status(session.capture_token)).rejects.toMatchObject({code:'invalid_capture_secret'});
  const replacement=await f.forms.pair(again.pairing_code,'https://forms.example');
  await expect(f.db.withVault(f.actor,false,tx=>f.memory.checkForm(tx,{
    kind:'form',text:'Alex',context,form_session_id:id,form_revision:revision
  }))).rejects.toMatchObject({code:'stale_form'});
  expect(await f.forms.finalize(f.actor,id,context,randomUUID())).toMatchObject({status:'awaiting_final_snapshot'});
  expect((await f.forms.status(replacement.capture_token)).snapshot_challenge).toBeTruthy();
  expect(f.ai.extractCalls).toBe(0);
});

it.each([false,true])('discards a correction unless independently supported (other support %s)',async independent=>{
  f.ai.extractions.push(extraction(f.vault,[{value:'Alex',quote:'Alex',value_quote:'Alex'}]));
  const original=await f.memory.remember(f.actor,'Alex',context,randomUUID()) as any;
  const session=await paired(),id=session.session_id,field=event('Jamie');
  await f.forms.capture(session.capture_token,{events:[field]});
  const key=randomUUID();
  await f.forms.finalize(f.actor,id,context,key);
  await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
  f.ai.extractions.push(extraction(f.vault,[{value:'Jamie',quote:`Full name [${field.field_key}]: "Jamie"`,
    value_quote:'Jamie',change:'correction',replaces:original.claim_ids}]));
  const edit=await f.forms.finalize(f.actor,id,context,key) as any;
  const corrected=await f.memory.decide(f.actor,edit.proposal_id,'approve','Use Jamie');
  if(independent){
    f.ai.extractions.push(extraction(f.vault,[{value:'Jamie',quote:'Jamie',value_quote:'Jamie'}]));
    await f.memory.remember(f.actor,'Jamie',context,randomUUID());
  }
  const discard=await f.memory.proposeDiscardForm(f.actor,id,'Forget this intake form') as any;
  expect(discard.preview.claims_losing_all_evidence.map((c:any)=>c.id)).toEqual(independent?[]:corrected.claim_ids);
  const result=await f.memory.decide(f.actor,discard.proposal_id,'approve','Discard the form');
  expect(result.removed_claims).toBe(independent?0:1);
  const recalled=await f.memory.recall(f.actor,'What is my name?',2);
  expect(recalled.claims.map(c=>c.value)).toEqual(independent?['Jamie']:[]);
});

it('makes a forget approval stale if a draft field is added or changed after preview',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'birthday',value:'May 12',quote:'May 12',value_quote:'May 12'}]));
  const saved=await f.memory.remember(f.actor,'Birthday May 12',context,randomUUID()) as any;
  const session=await paired();
  const preview=()=>f.memory.proposeForget(f.actor,saved.claim_ids,'Forget birthday') as Promise<any>;
  const approve=(proposal:any)=>f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget birthday');
  const first=await preview();
  expect(first.preview.fields_including_revisions).toEqual([]);
  await f.forms.capture(session.capture_token,{events:[event('May 12',1,'DOB')]});
  await expect(approve(first)).rejects.toMatchObject({code:'stale_proposal'});
  const second=await preview();
  expect(second.preview.fields_including_revisions).toMatchObject([{session_id:session.session_id,label:'DOB',revision:1}]);
  await f.forms.capture(session.capture_token,{events:[event('May 21',2,'DOB')]});
  await expect(approve(second)).rejects.toMatchObject({code:'stale_proposal'});
  const third=await preview();
  const sameValue=event('May 21',3,'DOB');
  await f.forms.capture(session.capture_token,{events:[sameValue]});
  await expect(approve(third)).rejects.toMatchObject({code:'stale_proposal'});
  expect(await rows(f,'form_revisions')).toHaveLength(3);
  expect(await rows(f,'claims')).toHaveLength(1);
  const last=await preview();
  expect((await f.forms.capture(session.capture_token,{events:[sameValue]})).accepted).toBe(0);
  await approve(last);
  expect(await rows(f,'form_revisions')).toHaveLength(0);
  expect(JSON.stringify(await rows(f,'deletion_receipts'))).not.toContain('DOB');
});
it('keeps the captured leaf label through an agent update, so forgetting still finds the field',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'date_of_birth',value:'May 12',quote:'Birthday May 12',value_quote:'May 12'}]));
  const saved=await f.memory.remember(f.actor,'Birthday May 12',context,randomUUID()) as any;
  // A long legend truncates the combined label before the field name.
  const session=await paired(),label='Applicant personal details for the household enrolment section, part one…';
  await f.forms.capture(session.capture_token,{events:[{...event('05-12',1,label),leaf_label:'Date of birth'}]});
  await f.forms.captureFromAgent(f.actor,session.session_id,{events:[{...event('05-13',2,label),origin:'agent'}]});
  const proposal=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget birthday') as any;
  expect(proposal.preview.fields_including_revisions).toMatchObject([{field_key:event('').field_key}]);
});
it('forgets a claim whose value quote is only partly redacted',async()=>{
  f.ai.extractions.push(extraction(f.vault,[
    {predicate:'medication',value:'Aspirin',quote:'I take Aspirin and Ibuprofen.',value_quote:'Aspirin'},
    {predicate:'medications',value:['Aspirin','Ibuprofen'],quote:'I take Aspirin and Ibuprofen.',value_quote:'Aspirin and Ibuprofen'}]));
  const [aspirin,both]=(await f.memory.remember(f.actor,'I take Aspirin and Ibuprofen.',context,randomUUID()) as any).claim_ids;
  const proposal=await f.memory.proposeForget(f.actor,[aspirin],'Forget Aspirin') as any;
  expect(proposal.preview.claims).toEqual(expect.arrayContaining([expect.objectContaining({id:both,loses_only_support:true})]));
  await f.memory.decide(f.actor,proposal.proposal_id,'approve','Forget Aspirin');
  expect(await rows(f,'claims')).toEqual([]);
});
it('does not count evidence redacted by an earlier forget as support when discarding a form',async()=>{
  const conditions=async(value:string,claims:any[])=>{
    const session=await paired(),key=randomUUID();
    await f.forms.capture(session.capture_token,{events:[event(value,1,'Conditions'),{...event('English',2,'Language'),field_key:randomUUID()}]});
    await f.forms.finalize(f.actor,session.session_id,context,key);
    await f.forms.checkpoint(session.capture_token,(await f.forms.status(session.capture_token)).snapshot_challenge,0);
    f.ai.extractions.push(extraction(f.vault,[...claims.map(c=>({quote:value,value_quote:c.value,...c})),{predicate:'language',value:'English',quote:'English',value_quote:'English'}]));
    return {session,ids:(await f.forms.finalize(f.actor,session.session_id,context,key) as any).claim_ids as string[]};
  };
  const first=await conditions('asthma, diabetes',[{predicate:'respiratory_condition',value:'asthma'},{predicate:'condition',value:'diabetes'}]);
  const second=await conditions('diabetes',[{predicate:'condition',value:'diabetes'}]);
  const diabetes=second.ids[0]!;
  const forget=await f.memory.proposeForget(f.actor,[first.ids[0]!],'Forget asthma') as any;
  await f.memory.decide(f.actor,forget.proposal_id,'approve','Forget asthma');
  const discard=await f.memory.proposeDiscardForm(f.actor,second.session.session_id,'Discard the second form') as any;
  expect(discard.preview.claims_losing_all_evidence.map((c:any)=>c.id)).toContain(diabetes);
});
it('prefers the receipt group over an older group on a restored field',async()=>{
  f.ai.extractions.push(extraction(f.vault,[{predicate:'medication',value:'Aspirin',quote:'Aspirin',value_quote:'Aspirin'}]));
  const saved=await f.memory.remember(f.actor,'Aspirin',context,randomUUID()) as any;
  const session=await paired(),older='e'.repeat(64),current='f'.repeat(64),field={...event('Aspirin',1,'Medication'),field_group:current};
  await f.forms.capture(session.capture_token,{events:[field]});
  const pending=await f.memory.proposeForget(f.actor,saved.claim_ids,'Forget medication');
  const result=await f.memory.decide(f.actor,pending.proposal_id,'approve','Forget medication') as any;
  const receipt=ReceiptSchema.parse((await rows(f,'deletion_receipts',{where:{id:result.receipt_id}}))[0]);
  // A backup taken before the control was renamed restores the field with its older group.
  const id=fieldId(session.session_id,field.field_key);
  await f.db.withVault(f.actor,true,async tx=>{
    await tx.remove('field_tombstones',id);
    await tx.put('form_fields',id,{session_id:session.session_id,field_key:field.field_key,field_group:older,label:'Medication',removed:false,value:'Aspirin',input_type:'text',page_path:'/intake',origin:'user',clocks:{},revision:1,observed_at:field.observed_at});
  });
  await reapplyDeletionReceipt(f.db,receipt);
  expect((await rows(f,'field_tombstones')).map(t=>t.field_group)).toEqual([current]);
});
