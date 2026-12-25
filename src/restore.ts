import { writeFile } from 'node:fs/promises';
import { z } from 'zod';
import { MemoryService } from './memory.js';
import { Database } from './db.js';
import type { MemoryAI } from './models.js';

export const ReceiptSchema=z.object({
  vault_id:z.uuid(),id:z.uuid(),lineage_ids:z.array(z.uuid()),source_ids:z.array(z.uuid()),
  field_refs:z.array(z.object({session_id:z.uuid(),field_key:z.string(),field_group:z.string().regex(/^[0-9a-f]{64}$/i).optional()})),removed_claims:z.number().int(),
  claim_ids:z.array(z.uuid()).default([]),session_ids:z.array(z.uuid()).default([]),request_keys:z.array(z.uuid()).default([]),created_at:z.string()
});
export type Receipt=z.infer<typeof ReceiptSchema>;

async function vaultIds(db:Database){
  // Include inactive vaults and vaults with no remaining directory entry.
  const heads=await db.container.items.query<{vault_id:string}>("SELECT c.vault_id FROM c WHERE c.id='vault'").fetchAll();
  return heads.resources.map(row=>row.vault_id);
}

export async function exportReceipts(db:Database,path:string){
  const receipts:Receipt[]=[];
  for(const vault of await vaultIds(db)){
    const rows=await db.withVaultId(vault,false,tx=>tx.find('deletion_receipts'),undefined,true);
    receipts.push(...z.array(ReceiptSchema).parse(rows));
  }
  // Exclusive creation preserves prior generations even if this run is interrupted.
  await writeFile(path,JSON.stringify(receipts,null,2),{mode:0o600,flag:'wx'});
  return receipts.length;
}

/** A backup cannot attest to current membership. Reissue tokens after replay. */
export async function resetRestoredAccess(db:Database){
  const removed=await db.revokeRestoredGrants();
  const memory=new MemoryService(db,{} as MemoryAI,'restore-does-not-call-models');
  for(const vault of await vaultIds(db)){
    await db.withVaultId(vault,true,async tx=>{
      await memory.invalidateCopies(tx);
      for(const session of await tx.find('form_sessions',{where:{status:'draft'}})){
        await tx.set('form_sessions',session.id,{pair_hash:null,capture_hash:null,checkpoint_revision:null,
          checkpoint_at:null,snapshot_challenge:null,revision:session.revision+1});
      }
      await db.bump(tx);
    },undefined,true);
  }
  return removed;
}

/** Administrative replay: disable serving until every receipt has been reapplied. */
export async function reapplyDeletionReceipt(db:Database,receipt:Receipt) {
  if(!await db.read(db.container,'vault',receipt.vault_id))return;
  const memory=new MemoryService(db,{} as MemoryAI,'restore-does-not-call-models');
  await db.withVaultId(receipt.vault_id,true,async tx=>{
    if((await tx.find('claims',{where:{lineage_id:receipt.lineage_ids},limit:1})).length)await memory.applyForget(tx,{lineages:receipt.lineage_ids});
    for(const id of receipt.session_ids){const form=await tx.get('form_sessions',id);if(form)await memory.discardForm(tx,{session_id:id,revision:form.revision});}
    // The backup may predate the forgotten claims but still hold their form answers.
    await memory.redactFieldLines(tx,receipt.field_refs);await memory.removeFields(tx,receipt.field_refs);await memory.removeClaims(tx,receipt.claim_ids);
    await memory.invalidateCopies(tx);
    for(const key of receipt.request_keys)await tx.put('operations',key,{request_key:key,request_hash:'',result:{},forgotten:true,lease_until:null});
    for(const session of await tx.find('form_sessions'))await tx.set('form_sessions',session.id,{pair_hash:null,capture_hash:null,checkpoint_revision:null,snapshot_challenge:null});
    await tx.put('deletion_receipts',receipt.id,receipt);await db.bump(tx);
  },undefined,true);
}
