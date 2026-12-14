/* Shared GIF selection, generation, preview and downloads for collected APPs. */
(function(){
  'use strict';
  var items=new Map(),outputs=new Map(),busy=false,downloading=false,viewItem=null,generationPromise=null,autoTimer=null;
  var rs=document.getElementById('rs'),rp=document.getElementById('rp');
  if(!rs||!rp||!window.AppGifEngine)return;
  var toolbar=document.createElement('div');toolbar.className='gif-toolbar';
  toolbar.innerHTML='<span id="gifStatus" role="status" aria-live="polite">勾选左侧图标后自动生成 GIF</span>';
  var status=toolbar.querySelector('#gifStatus'),actions=document.createElement('div');actions.className='gif-actions';
  actions.innerHTML='<button class="btn btn-p" type="button" id="gifDownload">下载全部勾选 GIF</button>';
  var downloadButton=actions.querySelector('button'),exportButton=document.getElementById('exportBtn');
  if(exportButton)actions.appendChild(exportButton);
  rs.insertBefore(toolbar,rs.querySelector('.tab'));
  function mountActions(){
    var bar=rp.querySelector('.pan.active .gif-result-bar');
    if(bar)bar.appendChild(actions);
    else toolbar.appendChild(actions);
  }
  var tabs=document.getElementById('rt');if(tabs)tabs.addEventListener('click',mountActions);
  var viewer=document.createElement('div');viewer.className='logo-view';viewer.hidden=true;
  viewer.innerHTML='<div class="logo-view-box" role="dialog" aria-modal="true" aria-labelledby="gifViewTitle"><div class="logo-view-head"><div class="logo-view-title" id="gifViewTitle"></div><div class="logo-view-actions"><button class="btn btn-s" type="button" data-gif-action="open">打开原图</button><button class="btn btn-s" type="button" data-gif-action="download">下载 GIF</button><button class="btn btn-s" type="button" data-gif-action="close" aria-label="关闭 GIF 预览">关闭</button></div><div class="logo-view-meta" id="gifViewMeta"></div></div><div class="logo-view-imgwrap"><img id="gifViewImg" alt=""></div></div>';
  document.body.appendChild(viewer);
  var previousFocus=null;
  function closeView(){viewer.hidden=true;viewer.querySelector('img').removeAttribute('src');viewItem=null;if(previousFocus&&previousFocus.isConnected)previousFocus.focus();}
  function openView(item,focus){
    if(!item||!item.bytes)return;
    previousFocus=focus||document.activeElement;viewItem=item;
    viewer.querySelector('#gifViewTitle').textContent=item.name+' · GIF 原图';
    viewer.querySelector('#gifViewMeta').textContent='原始分辨率 '+AppGifEngine.spec.w+'×'+AppGifEngine.spec.h+' px · '+item.frameCount+' 帧 · 无限循环 · '+(item.bytes.length/1024).toFixed(1)+' KB';
    viewer.querySelector('.logo-view-imgwrap').classList.remove('zoom');
    var img=viewer.querySelector('img');img.src=item.url;img.alt=item.name+' GIF 原图';
    viewer.hidden=false;viewer.querySelector('[data-gif-action="close"]').focus();
  }
  function safeName(name){return String(name||'APP').replace(/[<>:"/\\|?*\x00-\x1f]/g,'_').replace(/[. ]+$/,'').trim().slice(0,100)||'APP';}
  function saveItem(item){if(item&&item.bytes)saveXlsx(new Blob([item.bytes],{type:'image/gif'}),safeName(item.name)+'.gif');}
  viewer.addEventListener('click',function(event){
    if(event.target===viewer){closeView();return;}
    var button=event.target.closest('[data-gif-action]');
    if(button){
      if(button.dataset.gifAction==='close')closeView();
      if(button.dataset.gifAction==='download')saveItem(viewItem);
      if(button.dataset.gifAction==='open'&&viewItem)window.open(viewItem.url,'_blank','noopener');
    }else if(event.target.id==='gifViewImg')viewer.querySelector('.logo-view-imgwrap').classList.toggle('zoom');
  });
  document.addEventListener('keydown',function(event){
    if(viewer.hidden)return;
    if(event.key==='Escape')closeView();
    if(event.key==='Tab'){
      var buttons=Array.from(viewer.querySelectorAll('button')),first=buttons[0],last=buttons[buttons.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
    }
  });
  function selected(){return Array.from(items.values()).filter(function(item){return item.selected;});}
  function controls(message){
    var chosen=selected(),ready=chosen.filter(function(item){return item.bytes;}).length;
    downloadButton.disabled=busy||downloading||!chosen.length;
    downloadButton.textContent='下载全部勾选 GIF'+(chosen.length?'（'+chosen.length+'）':'');
    if(message)status.textContent=message;
    else status.textContent=chosen.length?'已勾选 '+chosen.length+' 项 · 已生成 '+ready+' 项 · 下载包含全部标签页的勾选结果':'勾选左侧图标后自动生成 GIF';
    rp.querySelectorAll('.gif-select,.gif-select-all').forEach(function(input){input.disabled=downloading||input.dataset.noIcon==='1';});
    rp.querySelectorAll('table').forEach(function(table){
      var all=table.querySelector('.gif-select-all'),checks=Array.from(table.querySelectorAll('.gif-select')).filter(function(input){return input.dataset.noIcon!=='1';});
      if(all){var checked=checks.filter(function(input){return input.checked;}).length;all.checked=!!checks.length&&checked===checks.length;all.indeterminate=checked>0&&checked<checks.length;all.disabled=downloading||!checks.length;}
    });
  }
  function paint(item){
    item.rows.forEach(function(row){
      row.querySelector('.gif-select').checked=item.selected;
      var slot=row.querySelector('.gif-slot');slot.replaceChildren();
      if(item.bytes){
        var image=document.createElement('img');image.className='app-logo app-gif-preview';image.src=item.url;
        image.alt=item.name+' GIF 预览';image.title=item.name+' · GIF（点击查看原图并下载）';image.tabIndex=0;image.setAttribute('role','button');
        image.dataset.gifKey=item.key;slot.appendChild(image);
      }else{
        var label=document.createElement('span');label.className='gif-placeholder';
        label.textContent=item.state==='processing'?'生成中':item.state==='error'?'重试':'GIF';
        label.title=item.error||'勾选后自动生成 GIF；失败时可取消勾选后重新勾选重试';slot.appendChild(label);
      }
      slot.classList.toggle('gif-error',item.state==='error');
      slot.setAttribute('aria-label',item.error||item.name+' GIF 预览');
    });
  }
  function refresh(){
    items.forEach(function(item){item.rows=[];});
    var live=new Set(),sources=new Set();
    rp.querySelectorAll('table').forEach(function(table){
      var head=table.querySelector('thead tr');
      if(head&&!head.querySelector('.gif-select-all')){
        var th=document.createElement('th');th.className='gif-select-cell';
        var all=document.createElement('input');all.type='checkbox';all.className='gif-select-all';all.setAttribute('aria-label','全选当前列表图标');all.title='全选当前列表图标';th.appendChild(all);head.insertBefore(th,head.firstChild);
      }
      table.querySelectorAll('tbody tr').forEach(function(row){
        var original=row.querySelector('img.app-logo:not(.app-gif-preview)'),name=row.querySelector('.app-name');
        if(!name)return;
        var source=original?original.getAttribute('src'):'',panel=row.closest('.pan');
        var key=row.dataset.gifKey||JSON.stringify([panel&&panel.id,row.dataset.appId||name.textContent,source]);
        row.dataset.gifKey=key;live.add(key);if(source)sources.add(source);
        var item=items.get(key);
        if(!item){item={key:key,name:name.textContent,source:source,selected:false,state:'idle',bytes:null,url:null,rows:[]};items.set(key,item);}
        item.rows.push(row);
        if(!row.querySelector('.gif-select')){
          var td=document.createElement('td');td.className='gif-select-cell';
          var check=document.createElement('input');check.type='checkbox';check.className='gif-select';check.dataset.gifKey=key;check.dataset.noIcon=source?'0':'1';check.setAttribute('aria-label','勾选 '+item.name+' 图标生成 GIF');check.title=source?'勾选图标生成 GIF':'该结果没有图标';td.appendChild(check);row.insertBefore(td,row.firstChild);
          var slot=document.createElement('span');slot.className='gif-slot';
          if(original){var style=getComputedStyle(original);slot.style.width=(parseFloat(style.flexBasis)||parseFloat(style.width)||34)+'px';slot.style.height=style.height;}
          name.parentNode.insertBefore(slot,name);
        }
        paint(item);
      });
    });
    items.forEach(function(item,key){if(!live.has(key)){if(viewItem===item)closeView();if(item.url)URL.revokeObjectURL(item.url);items.delete(key);}});
    outputs.forEach(function(value,source){if(!sources.has(source))outputs.delete(source);});
    mountActions();controls();
  }
  rp.addEventListener('change',function(event){
    var input=event.target;
    if(downloading)return;
    if(input.classList.contains('gif-select')){var item=items.get(input.dataset.gifKey);if(item){item.selected=input.checked;if(item.selected&&item.state==='error')item.state='idle';paint(item);}controls();scheduleGeneration();}
    if(input.classList.contains('gif-select-all')){
      input.closest('table').querySelectorAll('.gif-select').forEach(function(check){if(check.dataset.noIcon==='1')return;var item=items.get(check.dataset.gifKey);if(item){item.selected=input.checked;if(item.selected&&item.state==='error')item.state='idle';paint(item);}});controls();scheduleGeneration();
    }
  });
  document.addEventListener('click',function(event){
    var image=event.target.closest&&event.target.closest('.app-gif-preview');
    if(image){event.preventDefault();event.stopImmediatePropagation();openView(items.get(image.dataset.gifKey),image);}
  },true);
  rp.addEventListener('keydown',function(event){if((event.key==='Enter'||event.key===' ')&&event.target.classList.contains('app-gif-preview')){event.preventDefault();openView(items.get(event.target.dataset.gifKey),event.target);}});
  async function sourceBlob(item){
    if(/^data:|^blob:/.test(item.source)){var local=await fetch(item.source);if(!local.ok)throw new Error('图标读取失败');return local.blob();}
    if(typeof extOk!=='undefined'&&extOk&&typeof pickBestLogo==='function'){
      var raw=await pickBestLogo(item.source),binary=atob(raw.base64),bytes=new Uint8Array(binary.length);
      for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      return new Blob([bytes],{type:raw.contentType});
    }
    var controller=new AbortController(),timer=setTimeout(function(){controller.abort();},20000);
    try{var response=await fetch(item.source,{signal:controller.signal});if(!response.ok)throw new Error('图标读取失败，请连接扩展后重试');return await response.blob();}finally{clearTimeout(timer);}
  }
  function send(worker,file){return new Promise(function(resolve,reject){
    var timer=setTimeout(function(){worker.terminate();reject(new Error('GIF 生成超时，请重试'));},120000);
    worker.onmessage=function(event){clearTimeout(timer);event.data.error?reject(new Error(event.data.error)):resolve(event.data.result);};
    worker.onerror=function(event){clearTimeout(timer);reject(new Error(event.message||'GIF 生成失败'));};
    try{worker.postMessage(file);}catch(error){clearTimeout(timer);reject(error);}
  });}
  function getConcurrency(length,cores,memory,supported){
    cores=cores||2;memory=memory||4;
    return supported===false?1:Math.min(length,Math.max(1,Math.min(4,cores-1,memory<=2?1:memory<=4?2:4)));
  }
  function scheduleGeneration(){
    clearTimeout(autoTimer);
    autoTimer=setTimeout(function(){
      autoTimer=null;if(generationPromise||busy||downloading)return;
      var queue=selected().filter(function(item){return !item.bytes&&item.state!=='error';});
      if(!queue.length)return;
      generationPromise=generate(queue);
      generationPromise.finally(function(){generationPromise=null;if(selected().some(function(item){return !item.bytes&&item.state==='idle';}))scheduleGeneration();});
    },40);
  }
  async function generate(queue){
    if(busy||!queue.length)return;
    busy=true;controls('正在读取图标并生成 GIF…');
    var count=getConcurrency(queue.length,navigator.hardwareConcurrency,navigator.deviceMemory,typeof Worker!=='undefined'&&typeof OffscreenCanvas!=='undefined');
    var cursor=0,completed=0,failed=0,firstError='';
    async function lane(){
      var worker=null;
      try{
        while(cursor<queue.length){
          var item=queue[cursor++];if(items.get(item.key)!==item||!item.selected)continue;
          item.state='processing';item.error='';paint(item);
          try{
            var pending=outputs.get(item.source);
            if(!pending){
              pending=(async function(){
                var file=await sourceBlob(item);
                var prepared=await AppGifEngine.prepare(file);
                await new Promise(function(resolve){setTimeout(resolve,25);});
                if(typeof Worker!=='undefined'&&typeof OffscreenCanvas!=='undefined'){
                  if(!worker){try{worker=AppGifEngine.createWorker();}catch(error){worker=null;}}
                  if(worker)return send(worker,prepared);
                }
                return AppGifEngine.generate(file,prepared.textRects);
              })();
              outputs.set(item.source,pending);
              pending.catch(function(){if(outputs.get(item.source)===pending)outputs.delete(item.source);});
            }
            var result=await pending;
            if(items.get(item.key)!==item)continue;
            if(viewItem===item)closeView();if(item.url)URL.revokeObjectURL(item.url);
            item.bytes=result.bytes;item.frameCount=result.frameCount;item.url=URL.createObjectURL(new Blob([item.bytes],{type:'image/gif'}));item.state='done';
          }catch(error){
            item.state='error';item.error=/画面没有明显动效/.test(error.message||'')?'此图标在原工具的固定参数下未产生明显动效，未生成 GIF':error.message||'GIF 生成失败';failed++;if(!firstError)firstError=item.error;
            if(worker){worker.terminate();worker=null;}
          }
          paint(item);completed++;controls('已处理 '+completed+' / '+queue.length+' 项'+(failed?' · 失败 '+failed+' 项':''));
        }
      }finally{if(worker)worker.terminate();}
    }
    try{await Promise.all(Array.from({length:count},lane));}
    finally{
      busy=false;
      var chosen=selected(),ready=chosen.filter(function(item){return item.bytes;}).length;
      controls('已勾选 '+chosen.length+' 项 · 已生成 '+ready+' 项'+(failed?' · '+failed+' 项失败：'+firstError:'')+'。可点击 GIF 查看原图或下载全部勾选结果。');
    }
  }
  async function generateSelected(){return generate(selected().filter(function(item){return !item.bytes;}));}
  function downloadNames(queue){
    var used=new Set();return queue.map(function(item){var base=safeName(item.name),name=base+'.gif',suffix=2;while(used.has(name.toLocaleLowerCase()))name=base+' ('+(suffix++)+').gif';used.add(name.toLocaleLowerCase());return {name:name,item:item};});
  }
  async function downloadSelected(){
    if(busy||downloading)return;
    var queue=selected();if(!queue.length)return;
    downloading=true;controls('正在准备逐个下载 GIF…');
    try{
      await generate(queue.filter(function(item){return !item.bytes;}));
      var ready=queue.filter(function(item){return item.bytes&&items.get(item.key)===item;});
      if(!ready.length){status.textContent='没有可下载的 GIF，请检查生成失败的提示后重试。';return;}
      var entries=downloadNames(ready);
      for(var i=0;i<entries.length;i++){
        saveXlsx(new Blob([entries[i].item.bytes],{type:'image/gif'}),entries[i].name);
        controls('已逐个发起下载 '+(i+1)+' / '+entries.length+' 个 GIF');
        if(i+1<entries.length)await new Promise(function(resolve){setTimeout(resolve,250);});
      }
      status.textContent='已逐个发起 '+ready.length+' 个勾选 GIF 下载'+(ready.length<queue.length?'；'+(queue.length-ready.length)+' 项生成失败，未下载':'');
    }catch(error){status.textContent='批量下载失败：'+(error.message||error);}
    finally{downloading=false;controls(status.textContent);scheduleGeneration();}
  }
  downloadButton.addEventListener('click',downloadSelected);
  window.AppIconGif=Object.freeze({refresh:refresh,generateSelected:generateSelected,downloadSelected:downloadSelected,getConcurrency:getConcurrency});
  window.addEventListener('beforeunload',function(){items.forEach(function(item){if(item.url)URL.revokeObjectURL(item.url);});});
  refresh();
})();
