import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';
import type { Tx } from './db.js';
import type { Claim } from './models.js';
import { elapsed,telemetry } from './telemetry.js';

// Only an index of live facts. Source text, quoted evidence and embeddings stay
// in their canonical records. All reads use the authenticated vault partition.
export type Entry = Pick<Claim,'id'|'subject_id'|'domain'|'predicate'|'status'|'valid_from'|'valid_to'> & {terms:string[];summary?:string};
export type Topic = {subject_id:string;domain:string;count:number;predicates:string[];sample:string};
type Layers={overview:Topic[];context:Entry[]};
const version=2;
const maxCount=2000;
const maxRaw=4*1024*1024;
const maxPacked=480*1024;
const digest=(s:string)=>createHash('sha256').update(s).digest('hex');
const split=(s:string)=>s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu)??[];
const skip=new Set('a an and are as at be can did do does for from give had have i in is it list me my of on or our please show the to use used using was were what which where with you'.split(' '));
const normalize=(word:string)=>word.length>4&&word.endsWith('s')&&!word.endsWith('ss')?word.slice(0,-1):word;
export const terms=(text:string)=>[...new Set(split(text).filter(w=>!skip.has(w)).map(normalize))];

export function describe(c:Omit<Claim,'search_text'>,objectName?:string){
  const value=c.object_id?objectName??c.object_id:c.value;
  const dates=c.valid_from||c.valid_to?` [${c.valid_from??'?'} to ${c.valid_to??'?'}]`:'';
  const detail=typeof value==='string'?value:JSON.stringify(value);
  const qualifiers=Object.keys(c.qualifiers??{}).length?' '+JSON.stringify(c.qualifiers):'';
  return `${c.predicate.replaceAll('_',' ')} (${c.status}, ${c.modality})${dates} — ${detail}${qualifiers}`;
}

function encode(rows:Entry[]|Topic[],revision:number) {
  const raw=JSON.stringify(rows);
  if(Buffer.byteLength(raw)>maxRaw)return;
  const payload_gzip=gzipSync(raw,{level:1}).toString('base64');
  if(payload_gzip.length>maxPacked)return;
  return {version,revision,payload_gzip,checksum:digest(payload_gzip)};
}

export async function rebuildViews(tx:Tx):Promise<Layers|undefined>{
  const start=performance.now();
  const claims=await tx.find('claims',{where:{status:['active','historical']},orderBy:'recorded_at',descending:true,limit:maxCount+1});
  const groups=new Map<string,Topic>();
  const context:Entry[]=[];
  if(claims.length<=maxCount){
    for(const c of claims){
      const {id,subject_id,domain,predicate,status,valid_from,valid_to}=c;
      const key=JSON.stringify([subject_id,domain]);
      let topic=groups.get(key);
      if(!topic){
        topic={subject_id,domain,count:0,predicates:[],sample:id};
        groups.set(key,topic);
      }
      topic.count++;
      if(topic.predicates.length<8&&!topic.predicates.includes(predicate))topic.predicates.push(predicate);
      const text=c.search_text??[predicate,domain,JSON.stringify(c.value)].join(' ');
      // Never truncate qualifiers or duplicate an entity name across changes.
      const line=c.object_id?'':describe(c);
      context.push({id,subject_id,domain,predicate,status,valid_from,valid_to,
        summary:line&&line.length<=600?line:undefined,
        terms:terms(text).slice(0,256)});
    }
  }
  const overview=[...groups.values()];
  const l0=encode(overview,tx.revision),l1=encode(context,tx.revision);
  // L0 is the topic directory, L1 the context index; L2 reads canonical claims.
  // Report only views that are stored; a failed or retried commit discards them.
  const metrics={duration_ms:elapsed(start),claims:claims.length,topics:overview.length,entries:context.length,
    summaries:context.filter(e=>e.summary).length,overflow:!l0||!l1||claims.length>maxCount?1:0,l0_bytes:l0?.payload_gzip.length,l1_bytes:l1?.payload_gzip.length};
  // A large journal may store invalidations instead; report that as overflow, not usable levels.
  tx.afterCommit.push(()=>telemetry.event('view.rebuild',{metrics:tx.viewsDropped?{...metrics,overflow:1}:metrics}));
  // Never leave the old payload behind on overflow, even during deletion replay.
  if(!l0||!l1||claims.length>maxCount){
    const marker={version,revision:tx.revision,overflow:true};
    await tx.put('views','overview',marker);
    await tx.put('views','context',marker);
    return;
  }
  await tx.put('views','overview',l0);
  await tx.put('views','context',l1);
  return {overview,context};
}

export async function readView<K extends keyof Layers>(tx:Tx,layer:K):Promise<Layers[K]|undefined>{
  const row=await tx.get('views',layer);
  if(row?.version===version&&row.revision===tx.revision){
    if(row.overflow)return;
    if(typeof row.payload_gzip==='string'&&digest(row.payload_gzip)===row.checksum){
      try{
        const entries=JSON.parse(gunzipSync(Buffer.from(row.payload_gzip,'base64'),{maxOutputLength:maxRaw}).toString());
        if(Array.isArray(entries))return entries as Layers[K];
      }catch{ /* Rebuild damaged data from the canonical rows. */ }
    }
  }
  // First use after an upgrade also covers existing vaults without re-import.
  return (await rebuildViews(tx))?.[layer];
}

const synonyms:Record<string,string[]>={
  programming:['engineering','development'],language:['stack'],occupation:['job','profession'],
  model:['device','equipment'],device:['model','equipment'],
  job:['occupation'],birthday:['birth'],birthdate:['birth'],dob:['birth'],car:['vehicle'],vehicle:['car'],medication:['medicine'],
  medicine:['medication'],live:['residence'],residence:['address'],address:['residence'],preferred:['preference']
};
// Collective and second-person questions (our, you) are not about the signed-in member alone.
const complex=/\b(your|theirs|yours|you|we|our|ours|us|they|them|he|she|who|whose|why|how|compare|calculate|difference|since|before|after|between|when|currently|previously|current|latest|last|history|corrected|changed|should|recommend|not|never|except|without|wife|spouse|partner|daughter|son|child|children|husband|family|mother|father|their|his|her)\b/i;

// Words that name a whole predicate on their own, e.g. "DOB" for date_of_birth.
const names:Record<string,string>={dob:'date_of_birth',birthday:'date_of_birth',birthdate:'date_of_birth'};

export function rank(entries:Entry[],question:string,strict:boolean) {
  const words=terms(question.replace(/\bwhere (?:do i|did i) live\b/i,'residence'));
  if(!words.length||words.length>32)return [];
  if(strict){
    if(words.length>8||complex.test(question)||/[’']s\b|\bfor\s+(?!me\b)/i.test(question))return [];
    const key=words.join(' ');
    const exact=entries.filter(e=>terms(e.predicate).join(' ')===key);
    if(exact.length)return exact;
  }
  const hits=entries.map(e=>{
    const keys=split(e.predicate).map(normalize);
    // Matching a value or a suffix (e.g. "name" in "assistant_name")
    // cannot establish that the predicate answers a personal question.
    const asksForModel=words.length===1&&keys.length===2&&keys[0]===words[0]&&
      keys[1]==='model'&&/\bdo i use\b/i.test(question);
    // Filler words in a predicate ("of" in date_of_birth) need not appear in the question.
    // A predicate made only of filler words (e.g. "use") cannot be covered; a matching value is not enough.
    const meaningful=keys.filter(key=>!skip.has(key));
    const predicateCovered=words.some(word=>Object.hasOwn(names,word)&&names[word]===e.predicate)||
      meaningful.length>0&&meaningful.every(key=>words.some(word=>
        key===word||(Object.hasOwn(synonyms,word)&&synonyms[word]!.includes(key))));
    let score=0;
    const matched:string[]=[];
    for(const word of words){
      const alternatives=Object.hasOwn(synonyms,word)?synonyms[word]!: [];
      // A value can name another subject. Automatic coverage counts the predicate only.
      const known=strict?keys:e.terms;
      const weight=known.includes(word)?1:alternatives.some(a=>keys.includes(a))?0.9:
        alternatives.some(a=>known.includes(a))?0.7:0;
      if(weight){
        matched.push(word);
        score+=weight+(keys.includes(word)?0.25:0);
      }
    }
    if(strict&&!predicateCovered&&!asksForModel)score=0;
    return {entry:e,score,matched};
  }).filter(m=>m.score>0).sort((a,b)=>b.score-a.score);
  if(!hits.length)return [];
  const best=hits[0]!;
  // Accept short, high-coverage matches only. Broader or uncertain questions
  // go to ordinary semantic recall instead of returning an unrelated record.
  const candidates=hits.filter(h=>!strict?h.score>=best.score*0.5:
    h.matched.length>=Math.ceil(words.length*0.65)&&h.score>=best.score*0.55);
  if(strict){
    const matched=new Set(candidates.flatMap(h=>h.matched));
    // An unmatched word can identify another subject, even in a long query.
    if(matched.size!==words.length)return [];
  }
  return candidates.map(h=>h.entry);
}
