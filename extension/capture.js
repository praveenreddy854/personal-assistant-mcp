(()=>{
  if(globalThis.__personalMemorySnapshot)return;
  const deviceId=crypto.randomUUID(),seen=new Map(),forgotten=new Set();let bindingId,sequence=0,scanning=null,rerun=false;
  // A row keeps its key when another row is inserted, removed or moved.
  // Never recycle a sibling's key. It may already be tombstoned.
  const controlKeys=new WeakMap(),nextInstance=new Map();
  async function controlKey(element,base,type){
    const digest=await opaque(base);
    if(type==='radio')return digest; // One logical answer for the entire group.
    const previous=controlKeys.get(element);
    if(previous?.digest===digest)return previous.key;
    const instance=nextInstance.get(digest)??0;
    nextInstance.set(digest,instance+1);
    const key=instance?await opaque(base+'|instance:'+instance):digest;
    controlKeys.set(element,{digest,key});
    return key;
  }
  const all=(root,selector)=>{
    const found=[...root.querySelectorAll(selector)];
    for(const element of root.querySelectorAll('*'))if(element.shadowRoot)found.push(...all(element.shadowRoot,selector));
    return found;
  };
  const label=element=>(element.getAttribute('aria-label')||[...(element.labels??[])].map(l=>l.textContent).join(' ')||element.closest('label')?.textContent||element.getAttribute('name')||element.id||'Unlabeled field').trim().slice(0,500);
  const opaque=async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(b=>b.toString(16).padStart(2,'0')).join('');
  async function scan(origin='snapshot'){
    if(scanning){rerun=true;await scanning;if(rerun){rerun=false;return scan(origin);}return;}
    scanning=(async()=>{
      const context=await chrome.runtime.sendMessage({type:'capture:get-context'});if(!context)return;
      if(bindingId!==context.bindingId){
        bindingId=context.bindingId;
        seen.clear();forgotten.clear();
      }
      const elements=all(document,'input,textarea,select'),events=[],radioSeen=new Set();
      for(const [index,element] of elements.entries()){
        const type=(element.type??element.tagName).toLowerCase();
        if(['password','hidden','file','submit','button','reset','image'].includes(type)||/(?:^|\s)(?:one-time-code|current-password|new-password|cc-\S+)(?:\s|$)/i.test(element.autocomplete)||element.disabled)continue;
        const form=element.form,formIndex=form?[...document.forms].indexOf(form):-1;
        let shadowPath='',node=element;
        while(node.getRootNode().host){node=node.getRootNode().host;shadowPath=`${node.tagName}#${node.id}|`+shadowPath;}
        const identity=`${location.pathname}|${context.frameId}|${shadowPath}|${form?.id||form?.getAttribute('name')||formIndex}|${(type==='radio'?element.name:null)||element.id||element.name||label(element)||index}|${type}`;
        let fieldLabel=label(element),value,display;
        const legend=element.closest('fieldset')?.querySelector('legend')?.textContent?.trim();
        if(/\b(?:password|passcode|one[ -]time code|verification code|cvv|cvc|credit card number|social security number|ssn)\b/i.test(fieldLabel))continue;
        if(type==='radio'){
          if(radioSeen.has(identity))continue;radioSeen.add(identity);
          const group=elements.filter(e=>e.type==='radio'&&e.name===element.name&&e.form===form&&e.getRootNode()===element.getRootNode());
          const selected=group.find(e=>e.checked);
          value=selected?.value??null;
          fieldLabel=legend||element.name||fieldLabel;
          if(selected)display=label(selected);
        }else if(type==='checkbox')value=element.checked;
        else if(element.tagName==='SELECT'&&element.multiple)value=[...element.selectedOptions].map(option=>option.value);
        else value=element.value;
        if(element.tagName==='SELECT'&&element.value!==''){
          display=[...element.selectedOptions].map(option=>option.label.trim()).join(', ');
        }
        if(!display||display===String(value)||display===fieldLabel)display=undefined;
        else display=display.slice(0,1000);
        const base=identity+(type==='checkbox'?`|${element.value}|${fieldLabel}`:'');
        const key=await controlKey(element,base,type);
        if(forgotten.has(key))continue;
        const leaf_label=fieldLabel;
        if(legend&&legend!==fieldLabel&&type!=='radio')fieldLabel=`${legend} – ${fieldLabel}`.slice(0,500);
        const serialized=JSON.stringify({value,label:fieldLabel,leaf_label,display});
        if(seen.get(key)===serialized)continue;
        events.push({event_id:crypto.randomUUID(),device_id:deviceId,sequence:++sequence,field_key:key,label:fieldLabel.slice(0,500),leaf_label,value,display,
          input_type:type,observed_at:new Date().toISOString(),page_path:location.pathname.slice(0,1000),origin});
      }
      for(let offset=0;offset<events.length;offset+=100){
        const batch=events.slice(offset,offset+100),result=await chrome.runtime.sendMessage({type:'capture:events',bindingId:context.bindingId,events:batch});
        if(result?.error)throw new Error(result.error);
        if(result?.queued)for(const event of batch)seen.set(event.field_key,JSON.stringify({value:event.value,label:event.label,leaf_label:event.leaf_label,display:event.display}));
      }
      return {fields:elements.length,changes:events.length};
    })();
    try{return await scanning;}finally{scanning=null;}
  }
  let timer;
  const changed=()=>{clearTimeout(timer);timer=setTimeout(()=>void scan('user').catch(()=>{}),120);};
  document.addEventListener('input',changed,true);document.addEventListener('change',changed,true);
  document.addEventListener('focusout',()=>void scan('user').catch(()=>{}),true);
  globalThis.__personalMemorySnapshot=()=>scan('snapshot');
  globalThis.__personalMemoryForgetFields=(id,keys)=>{if(id!==bindingId)return;for(const key of keys){forgotten.add(key);seen.delete(key);}};
  setInterval(()=>void scan('programmatic').catch(()=>{}),1000);
  void scan().catch(()=>{});
})();
