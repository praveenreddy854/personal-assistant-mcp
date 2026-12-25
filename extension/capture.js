(()=>{
  if(globalThis.__personalMemorySnapshot)return;
  const deviceId=crypto.randomUUID(),seen=new Map(),forgotten=new Set(),forgottenGroups=new Set();let bindingId,sequence=0,scanning=null,rerun=false;
  // A row keeps its key when another row is inserted, removed or moved.
  // Never recycle a sibling's key. It may already be tombstoned.
  const controlKeys=new WeakMap(),nextInstance=new Map(),singletons=new Map(),tracked=new Map(),repeated=new Set();
  async function controlKey(element,base,type){
    const digest=await opaque(base);
    if(type==='radio')return {key:digest,digest}; // One logical answer for the entire group.
    const previous=controlKeys.get(element);
    if(previous?.digest===digest)return previous;
    let instance=nextInstance.get(digest)??0;
    // A framework may remount a single input. Keep its key and any
    // tombstone when there has never been a second live sibling.
    const first=singletons.get(digest)?.deref();
    if(instance===1&&(!first||first.isConnected===false))instance=0;
    if(instance===0)singletons.set(digest,new WeakRef(element));
    else singletons.delete(digest);
    nextInstance.set(digest,instance+1);
    const key=instance?await opaque(base+'|instance:'+instance):digest;
    const identity={digest,key};
    controlKeys.set(element,identity);
    return identity;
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
        seen.clear();forgotten.clear();forgottenGroups.clear();tracked.clear();
      }
      const elements=all(document,'input,textarea,select'),events=[],radioSeen=new Set(),present=new Map(),live=new Map();
      for(const [index,element] of elements.entries()){
        const type=(element.type??element.tagName).toLowerCase();
        if(['password','hidden','file','submit','button','reset','image'].includes(type)||/(?:^|\s)(?:one-time-code|current-password|new-password|cc-\S+)(?:\s|$)/i.test(element.autocomplete)||element.disabled)continue;
        const form=element.form,formIndex=form?[...document.forms].indexOf(form):-1;
        let shadowPath='',node=element;
        while(node.getRootNode().host){node=node.getRootNode().host;shadowPath=`${node.tagName}#${node.id}|`+shadowPath;}
        const scope=`${location.pathname}|${context.frameId}|${shadowPath}|${form?.id||form?.getAttribute('name')||formIndex}|`;
        const identity=scope+`${(type==='radio'?element.name:null)||element.id||element.name||label(element)||index}|${type}`;
        let fieldLabel=label(element),value,display;
        const legend=element.closest('fieldset')?.querySelector('legend')?.textContent?.trim();
        // A sensitive group (e.g. a "Social Security Number" fieldset, at any nesting level) covers each of its parts.
        // Walk composed ancestors so a control in a shadow root still sees the host's fieldsets.
        const legends=[];
        for(let node=element;node;node=node.parentElement??node.getRootNode().host)if(node.localName==='fieldset')legends.push(node.querySelector(':scope > legend')?.textContent??'');
        if(/\b(?:password|passcode|one[ -]time code|verification code|cvv|cvc|credit card number|social security number|ssn)\b/i.test(`${legends.join(' ')} ${fieldLabel}`))continue;
        if(type==='radio'){
          if(radioSeen.has(identity))continue;radioSeen.add(identity);
          const group=elements.filter(e=>e.type==='radio'&&e.name===element.name&&e.form===form&&e.getRootNode()===element.getRootNode());
          const selected=group.find(e=>e.checked);
          value=selected?.value??null;
          fieldLabel=(legend||element.name||fieldLabel).slice(0,500);
          if(selected)display=label(selected);
        }else if(type==='checkbox')value=element.checked;
        else if(element.tagName==='SELECT'&&element.multiple)value=[...element.selectedOptions].map(option=>option.value);
        else value=element.value;
        if(element.tagName==='SELECT'&&element.value!==''){
          display=[...element.selectedOptions].map(option=>option.label.trim()).join(', ');
        }
        if(!display||display===String(value)||display===fieldLabel)display=undefined;
        else display=display.slice(0,1000);
        const suffix=type==='checkbox'?`|${element.value}|${fieldLabel}`:'',base=identity+suffix;
        const {key,digest}=await controlKey(element,base,type);
        // Rows sharing a name are one logical group even when each control has a
        // unique ID. Its rows cannot be told apart after a remount or reload, nor
        // after a remount as another control type or answer representation.
        const group=await opaque(scope+`${element.name||element.id||label(element)||index}`);
        live.set(group,(live.get(group)??0)+1);
        if(forgotten.has(key)||forgottenGroups.has(group))continue;
        present.set(key,{node:new WeakRef(element),digest,group,form:form&&new WeakRef(form)});
        const leaf_label=fieldLabel;
        if(legend&&legend!==fieldLabel&&type!=='radio')fieldLabel=`${legend} – ${fieldLabel}`.slice(0,500);
        const serialized=JSON.stringify({value,label:fieldLabel,leaf_label,display});
        if(seen.get(key)===serialized){
          if(tracked.has(key))Object.assign(tracked.get(key),present.get(key));
          continue;
        }
        events.push({event_id:crypto.randomUUID(),device_id:deviceId,sequence:++sequence,field_key:key,field_group:group,label:fieldLabel.slice(0,500),leaf_label,value,display,
          input_type:type,observed_at:new Date().toISOString(),page_path:location.pathname.slice(0,1000),origin});
      }
      for(const [group,count] of live)if(count>1)repeated.add(group);
      // Retire a detached repeated control only in the same live form.
      // A page transition, hidden control or disabled field is not a removal.
      for(const [key,row] of tracked){
        if(present.has(key)||row.node.deref()?.isConnected||(row.form&&!row.form.deref()?.isConnected)||
          row.page_path!==location.pathname.slice(0,1000)||(nextInstance.get(row.digest)<2&&!repeated.has(row.group)))continue;
        events.push({event_id:crypto.randomUUID(),device_id:deviceId,sequence:++sequence,field_key:key,field_group:row.group,
          label:row.label,leaf_label:row.leaf_label,value:null,removed:true,input_type:row.input_type,
          observed_at:new Date().toISOString(),page_path:row.page_path,origin});
      }
      for(let offset=0;offset<events.length;offset+=100){
        const batch=events.slice(offset,offset+100),result=await chrome.runtime.sendMessage({type:'capture:events',bindingId:context.bindingId,events:batch});
        if(result?.error)throw new Error(result.error);
        if(result?.queued)for(const event of batch){
          const {field_key:key,label,leaf_label,input_type,page_path,value,display}=event;
          if(event.removed||forgotten.has(key)){seen.delete(key);tracked.delete(key);continue;}
          seen.set(key,JSON.stringify({value,label,leaf_label,display}));
          if(input_type!=='radio')tracked.set(key,{...present.get(key),label,leaf_label,input_type,page_path});
        }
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
  globalThis.__personalMemoryForgetFields=(id,keys,groups=[])=>{if(id!==bindingId)return;for(const key of keys){forgotten.add(key);seen.delete(key);tracked.delete(key);}for(const group of groups)forgottenGroups.add(group);};
  setInterval(()=>void scan('programmatic').catch(()=>{}),1000);
  void scan().catch(()=>{});
})();
