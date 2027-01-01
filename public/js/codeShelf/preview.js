// Scripts imported by the editor must run only in an opaque, disposable frame.
(() => {
  'use strict';
  const shelf=window.CodeShelf ||= {};
  const t=window.adminText;
  const scripts=['lib/three.min.js?v=185','threejsCompatibility.js','threejsIssueRegistry.js?v=5',
    'threejsWorldSanitizer.js?v=185fix4','threejsCodeNormalizer.js?v=ts4','threejsCodeRunner.js?v=2','lib/VOXLoader.js?v=1','codeShelf/frame.js?v=3'];

  function page(){
    // No user-provided text in the document. Pass only the normalized code via a private port.
    const nonce=Array.from(crypto.getRandomValues(new Uint8Array(18)),n=>n.toString(16).padStart(2,'0')).join('');
    const policy="default-src 'none'; script-src 'nonce-"+nonce+"' 'unsafe-eval'; style-src 'unsafe-inline'; "+
      "img-src data: blob:; base-uri 'none'; form-action 'none'; connect-src 'none'";
    return '<!doctype html><html><head><meta charset="utf-8">'+
      '<meta http-equiv="Content-Security-Policy" content="'+policy+'"><meta name="referrer" content="no-referrer">'+
      '<style>html,body{height:100%;margin:0;overflow:hidden}canvas{width:100%;height:100%;display:block;touch-action:none}</style></head><body>'+
      scripts.map(src=>'<script nonce="'+nonce+'" src="/js/'+src+'"></script>').join('')+'</body></html>';
  }
  // 预览子页仍无网络访问权。只传已知静态模型的二进制数据，不代理子页请求。
  async function readModels(code,signal){
    const models=[];
    let budget=24*1024*1024;
    for(const [key,path] of window.ThreeJSCodeRunner?.previewModels?.(code)||[]){
      try{
        const res=await fetch(path,{signal,credentials:'omit',redirect:'error'});
        if(!res.ok||!res.body||Number(res.headers.get('content-length'))>budget)continue;
        // 压缩响应常没有 Content-Length，按解压后的实际字节计数。
        const reader=res.body.getReader(),chunks=[];
        let total=0;
        while(true){
          const {done,value}=await reader.read();
          if(done)break;
          total+=value.byteLength;
          if(total>budget){await reader.cancel();break}
          chunks.push(value);
        }
        if(total>budget||total<4)continue;
        const bytes=await new Blob(chunks).arrayBuffer();
        const magic=String.fromCharCode(...new Uint8Array(bytes,0,4));
        if(magic!=='glTF'&&magic!=='VOX ')continue;
        models.push([key,bytes]);
        budget-=bytes.byteLength;
      }catch(e){if(signal.aborted)break}
    }
    return models;
  }
  async function readTextures(code,signal){
    const paths=window.ThreeJSCodeRunner?.previewTextures?.(code)||[];
    const textures=await Promise.all(paths.map(async path=>{
      try{
        const res=await fetch(path,{signal,credentials:'omit',redirect:'error'});
        if(!res.ok)return;
        const blob=await res.blob();
        if(blob.size<=2*1024*1024&&/^image\/(png|jpeg)$/.test(blob.type))return [path,blob];
      }catch(e){}
    }));
    return textures.filter(Boolean);
  }
  const count=n=>Number.isSafeInteger(n)&&n>=0?n:0;
  shelf.runPreview=(host,code,signal)=>new Promise((resolve,reject)=>{
    const frame=document.createElement('iframe');
    frame.title=t('Three.js 隔离预览','Isolated Three.js preview');
    frame.setAttribute('style','width:100%;height:100%;border:0;display:block');
    frame.setAttribute('sandbox','allow-scripts');
    frame.setAttribute('referrerpolicy','no-referrer');
    const channel=new MessageChannel();
    const files=new AbortController();
    let closed=false;
    function stop(e){
      if(closed)return;
      closed=true;
      files.abort();
      clearTimeout(timeout);
      frame.onload=null;
      frame.remove();
      channel.port1.close();
      channel.port2.close();
      signal.removeEventListener('abort',cancel);
      reject(e);
    }
    const cancel=()=>stop(new DOMException('Cancelled','AbortError'));
    const timeout=setTimeout(()=>stop(Error(t('预览超时，请检查代码或重试','Preview timed out. Check the code or retry.'))),18000);
    if(signal.aborted)return cancel();
    signal.addEventListener('abort',cancel,{once:true});
    channel.port1.onmessage=({data})=>{
      if(closed||!data)return;
      clearTimeout(timeout);
      channel.port1.onmessage=null;
      if(data.error)return stop(Error(String(data.error).slice(0,560)));
      if(!count(data.calls))return stop(Error(t('未检测到可显示的对象，请检查入口函数或场景内容。','Nothing visible. Check the entry function or scene contents.')));
      const cover=typeof data.cover==='string'&&data.cover.length<160000&&
        /^data:image\/(?:webp|png);base64,[a-z0-9+/=]+$/i.test(data.cover)?data.cover:'';
      resolve({cover,faces:count(data.faces),calls:count(data.calls),animated:data.animated===true,
        partial:data.partial===true,invalid:data.invalid===true,
        particles:count(data.particles),lights:count(data.lights)});
    };
    const assets=Promise.all([readModels(code,files.signal),readTextures(code,files.signal)]);
    frame.onload=async()=>{
      frame.onload=null;
      const [models,textures]=await assets;
      if(closed)return;
      const config=window.ThreeJSIssueRegistry?.getConfig();
      frame.contentWindow.postMessage({type:'code-shelf',code,models,textures,config,en:t('中','en')==='en'},'*',
        [channel.port2,...models.map(([,buffer])=>buffer)]);
    };
    frame.srcdoc=page();
    host.replaceChildren(frame);
  });
})();
