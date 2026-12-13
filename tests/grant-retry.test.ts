import { expect,it,vi } from 'vitest';
import { Database,memberActor,ownerKey,type Tx } from '../src/db.js';

const actor=memberActor('test-token');
const grant={id:ownerKey(actor),vault_id:'shared',self_id:'member'};
const head={id:'vault',vault_id:'shared',owner_key:'family',active:true,revision:1};

function fixture(){
  const db=Object.create(Database.prototype) as Database;
  let current:typeof grant|undefined=grant;
  let etag='first';
  db.read=async (_,id)=>{
    if(id===grant.id)return current;
    if(id==='vault')return {...head,_etag:etag};
    throw new Error('Unexpected read');
  };
  return {
    db,
    replaceGrant(value?:typeof grant){current=value;},
    changeVault(){etag='second';}
  };
}

it.each([
  ['deleted',undefined],
  ['moved to another vault',{...grant,vault_id:'other'}],
  ['assigned to another member',{...grant,self_id:'other'}]
] as const)('denies a retry when the grant is %s during recovery',async (_,replacement)=>{
  const {db,replaceGrant,changeVault}=fixture();
  const recover=db.recover.bind(db);
  let attempts=0;
  db.recover=async vault=>{
    const recovered=await recover(vault);
    if(++attempts===2)replaceGrant(replacement);
    return recovered;
  };
  const read=vi.fn(async ()=>{
    changeVault(); // Force an ETag mismatch on the first read.
    return 'family data';
  });
  await expect(db.withVault(actor,false,read)).rejects.toMatchObject({code:'not_invited',status:403});
  expect(attempts).toBe(2);
  expect(read).toHaveBeenCalledTimes(1);
});

it('retries with the original identity while the grant is valid',async ()=>{
  const {db,changeVault}=fixture();
  const read=vi.fn(async (tx:Tx)=>{
    expect(tx.self).toBe(grant.self_id);
    expect(tx.grant).toBe(grant.id);
    changeVault();
    return 'family data';
  });
  await expect(db.withVault(actor,false,read)).resolves.toBe('family data');
  expect(read).toHaveBeenCalledTimes(2);
});

it('discards a result if the member is removed during the operation',async ()=>{
  const {db,replaceGrant}=fixture();
  await expect(db.withVault(actor,false,async ()=>{
    replaceGrant();
    return 'family data';
  })).rejects.toMatchObject({code:'not_invited',status:403});
});
