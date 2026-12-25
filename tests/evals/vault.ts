import { createHash, randomUUID } from 'node:crypto';
import { Database, memberActor, Tx } from '../../src/db.js';
import { rebuildViews } from '../../src/views.js';
import { MemoryService } from '../../src/memory.js';
import { FormService } from '../../src/forms.js';
import { requireThat } from '../../src/errors.js';
import type { ClaimDraft, MemoryAI } from '../../src/models.js';
import { context, extraction, ScriptedAI } from '../helpers.js';

const cosine=(a:number[],b:number[])=>{let dot=0,x=0,y=0;for(let i=0;i<a.length;i++){dot+=a[i]!*b[i]!;x+=a[i]!*a[i]!;y+=b[i]!*b[i]!;}return dot/Math.sqrt(x*y);};

// Keep all writes in one real Tx overlay. The backing partition is empty, so
// keyword and graph queries see pending writes. Like the store, a write that
// changes claims bumps the revision and rebuilds the views. With `vectors`,
// semantic search ranks pending claim embeddings by exact cosine similarity
// (Cosmos uses an approximate DiskANN index over the same vectors).
export async function syntheticVault(options:{vectors?:boolean}={}) {
  const actor = memberActor('eval-member');
  const db = Object.create(Database.prototype) as Database;
  Object.assign(db, {
    read: async () => undefined,
    container: { items: { query: () => ({ fetchAll: async () => ({ resources: [] }) }) } }
  });
  const tx = new Tx(db, { id: 'vault', vault_id: randomUUID(), owner_key: 'family', active: true, revision: 0 });
  const state=()=>new Map([...tx.changes].map(([key,change])=>[key,JSON.stringify((change as any).resourceBody?.data??change)]));
  db.withVault = async (_actor, write, run) => {
    const revision=tx.revision,before=state();
    const result=await run(tx);
    if(write&&tx.revision===revision&&[...state()].some(([key,value])=>key.startsWith('claims_')&&before.get(key)!==value))tx.revision++;
    if(write&&tx.revision!==revision)await rebuildViews(tx);
    // The shared transaction stands in for a stored commit after each write.
    for(const callback of tx.afterCommit.splice(0))if(write)callback();
    return result;
  };
  db.withSessionSecret = async (secret, pair, run) => db.withVault(actor, true, async () => {
    const session = await tx.get('form_sessions', secret.split('.')[1] ?? '');
    const hash = createHash('sha256').update(secret).digest('hex');
    requireThat(session?.status === 'draft' && session[pair ? 'pair_hash' : 'capture_hash'] === hash,
      'invalid_capture_secret', 'The pairing code or capture token is invalid, expired, or revoked.', 401);
    return run(tx, session);
  });
  if (options.vectors) tx.semantic = async (embedding, version, query, limit = 60) => {
    const rows = await tx.find('claims', { ...query, where: { ...query.where, embedding_version: version } });
    return rows.flatMap(data => {
      const vector = (tx.changes.get(`claims_${data.id}`) as any)?.resourceBody?.embedding as number[] | undefined;
      return vector ? [{ data, score: cosine(embedding, vector) }] : [];
    }).sort((a, b) => b.score - a.score).slice(0, limit);
  };
  const self = randomUUID(), other = randomUUID();
  tx.self = self;
  await tx.put('entities', self, { kind: 'person', name: 'Alex', aliases: [], search_tokens: ['alex'] });
  await tx.put('entities', other, { kind: 'person', name: 'Sam', aliases: [], search_tokens: ['sam'] });
  const ai = new ScriptedAI();
  const memory = new MemoryService(db, ai, 'eval');
  const write = async (text: string, ...claims: Partial<ClaimDraft>[]) => {
    ai.extractions.push(extraction(self, claims));
    return memory.remember(actor, text, context, randomUUID());
  };
  const fact = async (quote: string, predicate: string, value: string | number | boolean,
                      details: Partial<ClaimDraft> = {}) => {
    let result = await write(quote, { quote, predicate, value, value_quote: String(value), ...details });
    // Another value for an existing predicate (a second medication) is proposed for review; approve it like the user would.
    if (result.status === 'approval_required' && (details.change ?? 'add') === 'add') result = await memory.decide(actor, result.proposal_id, 'approve', quote);
    if (result.status !== 'saved' || result.claim_ids.length !== 1) throw Error('Failed to seed ' + quote);
    return { id: result.claim_ids[0] as string, source: result.source_id as string, quote, value };
  };
  /** Adds another person to the vault, e.g. a child whose forms are captured. */
  const person = async (name: string) => {
    const id = randomUUID();
    await tx.put('entities', id, { kind: 'person', name, aliases: [], search_tokens: [name.toLowerCase()] });
    return id;
  };
  return { actor, memory, forms: new FormService(memory), ai, self, other, write, fact, person, tx };
}

/** Seeds with scripted extraction but real embeddings, then hands every model call to `live`. */
export async function liveVault(live: MemoryAI) {
  const vault = await syntheticVault({ vectors: true });
  vault.ai.embed = text => live.embed(text);
  vault.ai.embedMany = texts => live.embedMany(texts);
  return { ...vault, goLive: () => { vault.memory.ai = live; } };
}

export async function profile() {
  const vault = await syntheticVault();
  const { fact, other } = vault;
  const facts = {
    birth: await fact('I was born on 1991-05-21.', 'birthday', '1991-05-21'),
    samBirth: await fact('Sam was born on 1988-02-03.', 'DOB', '1988-02-03', { subject_ref: other }),
    job: await fact('I work as a cartographer.', 'occupation', 'cartographer', { domain: 'work' }),
    language: await fact('I use Rust at work.', 'programming_language', 'Rust', { domain: 'work' }),
    spoken: await fact('I speak Bengali.', 'spoken_language', 'Bengali'),
    desired: await fact('My desired salary for the Atlas application is 84000.', 'desired_salary', 84000,
      { domain: 'work', qualifiers: { application: 'Atlas' } }),
    dependents: await fact('I have 0 dependents.', 'dependents', 0),
    smoker: await fact('Smoker: false', 'smoker', false, { domain: 'health' }),
    trip: await fact('I plan to visit Kyoto.', 'destination', 'Kyoto', { domain: 'travel', modality: 'planned' }),
    inquiry: await fact('I asked about buying a PineBook.', 'laptop_question', 'PineBook', { domain: 'devices' })
  };
  return { ...vault, facts };
}
