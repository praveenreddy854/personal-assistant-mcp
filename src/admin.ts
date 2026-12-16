import 'dotenv/config';
import { AggregateAuthenticationError } from '@azure/identity';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { Database } from './db.js';
import { ReceiptSchema,reapplyDeletionReceipt,resetRestoredAccess,exportReceipts } from './restore.js';

async function main(){
  const endpoint=process.env.COSMOS_ENDPOINT;if(!endpoint)throw new Error('COSMOS_ENDPOINT is required');
  const local=['localhost','127.0.0.1','[::1]'].includes(new URL(endpoint).hostname);
  if(process.env.COSMOS_KEY&&!local)throw new Error('Azure Cosmos DB uses Entra credentials, not account keys');
  const db=new Database({endpoint,database:process.env.COSMOS_DATABASE,container:process.env.COSMOS_CONTAINER,directoryContainer:process.env.COSMOS_DIRECTORY_CONTAINER,key:process.env.COSMOS_KEY});
  try{
    await db.initialize();
    const command=process.argv[2];
    if(command==='initialize')console.log('Cosmos containers verified. Azure infrastructure creates the partition and vector policies.');
    else if(command==='invite'){
      const [issuer,subject,email]=process.argv.slice(3);if(!issuer||!subject)throw new Error('Usage: npm run invite -- <issuer> <stable-subject-or-oid> [display-email]');
      console.log(`Invited identity. Vault: ${await db.invite({issuer,subject},email)}`);
    }else if(command==='add-member'){
      const name=process.argv.slice(3).join(' ').trim();if(!name)throw new Error('Usage: npm run add-member -- <name>');
      console.log(`Added ${name}. Give them this token (shown once) to use as "Authorization: Bearer <token>":\n${await db.addMember(name)}`);
    }else if(command==='remove-member'){
      const name=process.argv.slice(3).join(' ').trim();if(!name)throw new Error('Usage: npm run remove-member -- <name>');
      console.log(`Revoked ${await db.removeMember(name)} token(s) for ${name}. Their memories stay in the family vault.`);
    }else if(command==='export-deletions'){
      const path=process.argv[3];if(!path)throw new Error('Provide an export path independent of database backups.');
      const count=await exportReceipts(db,path);
      console.log(`Exported ${count} content-free deletion receipts to ${path}`);
    }else if(command==='restore-deletions'){
      if(process.env.SERVING_ENABLED!=='false')throw new Error('Set SERVING_ENABLED=false and disable the deployed application before restore replay');
      const path=process.argv[3];if(!path)throw new Error('Provide a receipt export newer than the restored backup');
      const receipts=z.array(ReceiptSchema).parse(JSON.parse(await readFile(path,'utf8')));
      for(const receipt of receipts)await reapplyDeletionReceipt(db,receipt);
      const removed=await resetRestoredAccess(db);
      console.log(`Revoked ${removed} restored family grants. Reissue tokens to verified members after replay.`);
      console.log(`Reapplied ${receipts.length} receipts. Verify the restored store before enabling serving; capture secrets were revoked.`);
    }else throw new Error('Use initialize, invite, add-member, remove-member, export-deletions or restore-deletions');
  }finally{await db.close();}
}
main().catch(error=>{
  if(error instanceof AggregateAuthenticationError){
    console.error('No Azure credential was available for Cosmos DB. MCP member tokens cannot authenticate database administration.');
    if(process.platform==='darwin' && error.message.includes('Azure CLI could not be found'))
      console.error('Install Azure CLI on macOS with `brew install azure-cli`.');
    console.error('Run `az login` in the resource tenant or use a managed identity on a private runner. Verify private network access and Cosmos data roles with `npm run db:initialize` before retrying.');
  }else console.error(error.message);
  process.exitCode=1;
});
