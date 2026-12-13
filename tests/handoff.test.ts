import { it,expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { FormService } from '../src/forms.js';
import { MemoryService } from '../src/memory.js';
import { Database,Tx } from '../src/db.js';
import { ScriptedAI,context } from './helpers.js';

it.each([undefined,'new-grant'])('invalidates prepared snapshots on handoff (grant %s)',async grant=>{
  const actor={issuer:'test',subject:'a',clientId:'client'},id=randomUUID();
  const db=Object.create(Database.prototype) as Database;
  const tx=new Tx(db,{id:'vault',vault_id:randomUUID(),owner_key:'owner',revision:5,active:true});
  tx.grant=grant;
  db.withVault=async (_actor,_write,run)=>run(tx);
  await tx.put('form_sessions',id,{status:'draft',revision:7,capture_hash:'old',capture_expires:'later',
    checkpoint_revision:7,checkpoint_at:new Date().toISOString(),snapshot_challenge:'old'});
  const memory=new MemoryService(db,new ScriptedAI(),'v1');
  await new FormService(memory).pairAgain(actor,id);
  expect(await tx.get('form_sessions',id)).toMatchObject({revision:8,capture_hash:null,capture_expires:null,
    checkpoint_revision:null,checkpoint_at:null,snapshot_challenge:null,grant:grant??null});
  await expect(memory.checkForm(tx,{kind:'form',text:'Alex',context,form_session_id:id,form_revision:7}))
    .rejects.toMatchObject({code:'stale_form'});
  expect(tx.revision).toBe(6);
});
