const http=require('http'),fs=require('fs'),path=require('path'),sala=require('./sala'),crypto=require('crypto');
try{for(const l of fs.readFileSync(path.join(__dirname,'.env'),'utf8').split(/\r?\n/)){const m=l.match(/^(\w+)=(.+)$/);if(m)process.env[m[1]]??=m[2].trim()}}catch{}
const DOM=process.env.DOMINIO||'',PASS=process.env.CLAVE_ADMIN||'';
if(DOM&&PASS.length<10){console.error('CLAVE_ADMIN debe tener al menos 10 caracteres');process.exit(1)}
const PORT=Number(process.env.PORT)||3000, MUS=path.join(__dirname,'musica'), DB=path.join(__dirname,'datos.json');
let db={auto:true,programas:[],nombre:'Mi Radio'};
try{db={...db,...JSON.parse(fs.readFileSync(DB,'utf8'))}}catch{}
db.clave=db.clave||crypto.randomBytes(9).toString('hex');
let cargado=false;
const save=()=>{fs.writeFileSync(DB,JSON.stringify(db,null,2));
  if(cargado&&process.env.SUPABASE_URL) sb('estado',{method:'POST',headers:{Prefer:'resolution=merge-duplicates'},body:JSON.stringify({id:'radio',datos:db})}).catch(e=>console.error(e.message))};
save();
fs.mkdirSync(MUS,{recursive:true});
const songs=()=>fs.readdirSync(MUS).filter(f=>/\.mp3$/i.test(f)).sort();
const listeners=new Set(),frenos=new Map(),votados=new Set();
const JIN=path.join(__dirname,'jingles'),GRA=path.join(__dirname,'grabaciones');
for(const d of [JIN,GRA]) fs.mkdirSync(d,{recursive:true});
const mp3=d=>{try{return fs.readdirSync(d).filter(f=>/\.mp3$/i.test(f)).sort()}catch{return[]}};
let cont=0,dirActual=MUS,clavePrograma='',grab=null,chat=[],historial=[],hablando=[],reacciones=[],nr=0;
const {spawn}=require('child_process');
let descarga='',cadena=Promise.resolve();
const carpetaSubida=c=>c==='jingles'?JIN:carpetaDe({carpeta:c});
const biblioteca=()=>{
  const dirs=[['',MUS],['jingles',JIN],...fs.readdirSync(MUS,{withFileTypes:true}).filter(x=>x.isDirectory()&&x.name!=='jingles').map(x=>[x.name,path.join(MUS,x.name)])];
  return dirs.flatMap(([carpeta,d])=>mp3(d).map(nombre=>({carpeta,nombre})));
};
// Iguala el volumen y añade fundido de entrada y salida
const procesar=f=>cadena=cadena.then(()=>new Promise(ok=>{
  const tmp=f+'.tmp';descarga='Ajustando sonido: '+path.basename(f);
  const p=spawn('ffmpeg',['-y','-i',f,'-vn','-af','loudnorm=I=-16:TP=-1.5,afade=t=in:d=2,areverse,afade=t=in:d=3,areverse','-ar','44100','-ac','2','-b:a','128k','-f','mp3',tmp]);
  p.stderr.resume();p.on('error',()=>{descarga='Falta ffmpeg: el sonido no se ha ajustado';ok()});
  p.on('close',c=>{if(c===0){fs.renameSync(tmp,f);descarga='Sonido ajustado'}else fs.rmSync(tmp,{force:true});ok()});
}));
const videoAhora=()=>{const v=db.videos||[],total=v.reduce((n,x)=>n+x.dur,0);if(!total)return null;let t=(Date.now()/1000)%total;for(const x of v){if(t<x.dur)return{id:x.id,titulo:x.titulo,seg:Math.floor(t)};t-=x.dur}};
const SB=process.env.SUPABASE_URL,KEY=process.env.SUPABASE_KEY;
const sb=(ruta,op={})=>fetch(SB+'/rest/v1/'+ruta,{...op,headers:{apikey:KEY,...(KEY.startsWith('eyJ')?{Authorization:'Bearer '+KEY}:{}),'Content-Type':'application/json',...op.headers}}).then(r=>{if(!r.ok)throw Error('Supabase '+r.status);return r});
const DIAS=['Domingo','Lunes','Martes','Miércoles','Jueves','Viernes','Sábado'];
const activo=()=>{const n=new Date(),h=n.toTimeString().slice(0,5);return db.programas.find(p=>p.dia===DIAS[n.getDay()]&&p.hora<=h&&h<(p.fin||'24:00'))};
const carpetaDe=p=>p&&p.carpeta?path.join(MUS,path.basename(p.carpeta)):MUS;
let frames=[],pos=0,current=null,queue=[],idx=0,live=null,clock=Date.now();

const BR={1:[0,32,40,48,56,64,80,96,112,128,160,192,224,256,320],2:[0,8,16,24,32,40,48,56,64,80,96,112,128,144,160]};
const SR={3:[44100,48000,32000],2:[22050,24000,16000],0:[11025,12000,8000]};
function parse(b){
  const out=[];let i=0;
  if(b.slice(0,3).toString()==='ID3') i=10+((b[6]<<21)|(b[7]<<14)|(b[8]<<7)|b[9]);
  while(i+4<b.length){
    const v=(b[i+1]>>3)&3, layer=(b[i+1]>>1)&3, br=b[i+2]>>4, sr=(b[i+2]>>2)&3;
    if(b[i]!==255||(b[i+1]&224)!==224||v===1||layer!==1||br===0||br===15||sr===3){i++;continue}
    const rate=SR[v][sr], kbps=BR[v===3?1:2][br], samples=v===3?1152:576;
    const len=Math.floor(samples/8*kbps*1000/rate)+((b[i+2]>>1)&1);
    out.push({data:b.subarray(i,i+len),ms:samples/rate*1000});i+=len;
  }
  return out;
}
function next(){
  let dir=carpetaDe(activo()); if(!mp3(dir).length) dir=MUS;
  const list=mp3(dir),j=mp3(JIN); let name;
  if(db.jingleCada!==0&&j.length&&cont>=(db.jingleCada||4)){name=j[Math.floor(Math.random()*j.length)];dir=JIN;cont=0}
  else{
    name=queue.shift();
    if(name&&fs.existsSync(path.join(MUS,name))) dir=MUS; else name=list.length?list[idx++%list.length]:null;
    cont++;
  }
  if(!name){current=null;frames=[];return}
  current=name;dirActual=dir;pos=0;
  if(dir!==JIN){historial.unshift({hora:new Date().toTimeString().slice(0,5),cancion:name.replace(/\.mp3$/i,'')});historial.length=Math.min(historial.length,30)}
  try{frames=parse(fs.readFileSync(path.join(dir,name)))}catch{frames=[]}
}
const send=buf=>{for(const r of listeners){ if(r.writableLength>1e6){r.destroy();listeners.delete(r)} else r.write(buf)}};
setInterval(()=>{
  const now=Date.now();
  if(live){ if(now-live.last>5000) live=null; clock=now; return }
  if(!db.auto){clock=now;return}
  if(now-clock>2000) clock=now;
  const k=JSON.stringify(activo()||'');
  if(k!==clavePrograma){clavePrograma=k;next()}
  const chunk=[];
  while(clock<now+500){
    if(pos>=frames.length){next(); if(!frames.length){clock=now+1000;break}}
    chunk.push(frames[pos].data);clock+=frames[pos++].ms;
  }
  if(chunk.length) send(Buffer.concat(chunk));
},200);

const cover=name=>{
  const carpeta=path.relative(MUS,carpetaDe(activo())),base=name?name.replace(/\.mp3$/i,''):'';
  for(const n of [base,carpeta&&carpeta+'/logo','logo']) for(const e of ['jpg','jpeg','png','webp'])
    if(n&&fs.existsSync(path.join(MUS,n+'.'+e))) return '/portada/'+encodeURIComponent(n+'.'+e);
  return null;
};
const state=()=>({nombre:db.nombre,auto:db.auto,live:live&&live.titulo,cancion:current&&current.replace(/\.mp3$/i,''),
  portada:cover(live?null:current),oyentes:listeners.size,programas:db.programas,programa:activo()?.titulo||null,
  jingleCada:db.jingleCada??4,historial,chat,hablando:live?hablando:[],grabaciones:mp3(GRA).reverse(),efectos:mp3(JIN),reacciones,fuente:db.fuente||'mp3',video:videoAhora(),cola:[...queue]});
const json=(res,d,code=200)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(d))};
const file=(res,p,type)=>fs.readFile(p,(e,d)=>{if(e){res.writeHead(404);return res.end('No encontrado')}res.writeHead(200,{'Content-Type':type});res.end(d)});
const body=(req,max)=>new Promise((ok,no)=>{const a=[];let n=0;req.on('data',c=>{n+=c.length;if(n>max){no(Error('Archivo demasiado grande'));req.destroy()}else a.push(c)});req.on('end',()=>ok(Buffer.concat(a)));req.on('error',no)});
const types={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp'};

http.createServer(async(req,res)=>{
  try{
    const h=req.headers.host||'';
    if(DOM?h!==DOM:!/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(h)){res.writeHead(403);return res.end()}
    const u=new URL(req.url,'http://localhost'),p=u.pathname;
    const publica=(p==='/api/web'&&req.method==='GET')||['/','/sala','/obs','/yt.js','/stream.mp3','/api/estado','/api/chat','/api/reaccion','/api/voto'].includes(p)||/^\/(portada|grab|rtc)\//.test(p);
    const dada=Buffer.from((req.headers.authorization||'').slice(6),'base64').toString().split(':').slice(1).join(':');
    const hash=x=>crypto.createHash('sha256').update(x).digest();
    if(DOM&&!publica&&!crypto.timingSafeEqual(hash(dada),hash(PASS))){
      if(dada) await new Promise(r=>setTimeout(r,1500));
      res.writeHead(401,{'WWW-Authenticate':'Basic realm="Radio"'});return res.end('Acceso restringido');
    }
    if(p==='/api/chat'||p==='/api/reaccion'){const ip=req.headers['x-forwarded-for']||req.socket.remoteAddress;if(Date.now()-(frenos.get(ip)||0)<800)return json(res,{error:'Despacio'},429);frenos.set(ip,Date.now())}
    if(p==='/') return file(res,path.join(__dirname,'public/index.html'),'text/html; charset=utf-8');
    if(p==='/control') return file(res,path.join(__dirname,'public/control.html'),'text/html; charset=utf-8');
    if(p==='/sala') return file(res,path.join(__dirname,'public/sala.html'),'text/html; charset=utf-8');
    if(p==='/api/clave') return json(res,{clave:db.clave});
    if(p==='/stream.mp3'){
      res.writeHead(200,{'Content-Type':'audio/mpeg','Cache-Control':'no-store','Access-Control-Allow-Origin':'*'});
      listeners.add(res);req.on('close',()=>listeners.delete(res));return;
    }
    if(p==='/api/web'&&req.method==='GET') return json(res,{artistas:db.artistas||[],top:db.top||[],noticias:db.noticias||[],aviso:db.aviso||''});
    if(p==='/editor') return file(res,path.join(__dirname,'public/editor.html'),'text/html; charset=utf-8');
    if(p==='/api/estado') return json(res,state());
    if(p==='/api/admin') return json(res,{...state(),biblioteca:biblioteca(),descarga,videos:db.videos||[]});
    if(p==='/estudio') return file(res,path.join(__dirname,'public/sala.html'),'text/html; charset=utf-8');
    if(p==='/yt.js') return file(res,path.join(__dirname,'public/yt.js'),'text/javascript');
    if(p==='/cancion'){const x=biblioteca().find(x=>x.carpeta===u.searchParams.get('c')&&x.nombre===u.searchParams.get('n'));
      return x?file(res,path.join(x.carpeta==='jingles'?JIN:path.join(MUS,x.carpeta),x.nombre),'audio/mpeg'):json(res,{},404)}
    if(p==='/obs') return file(res,path.join(__dirname,'public/obs.html'),'text/html; charset=utf-8');
    if(p.startsWith('/grab/')||p.startsWith('/efecto/')){
      const g=p.startsWith('/grab/');return file(res,path.join(g?GRA:JIN,path.basename(decodeURIComponent(p.slice(g?6:8)))),'audio/mpeg');
    }
    if(p.startsWith('/portada/')){
      const n=path.normalize(decodeURIComponent(p.slice(9))).replace(/^(\.\.[\/\\])+/,''),t=types[n.split('.').pop().toLowerCase()];
      return t?file(res,path.join(MUS,n),t):json(res,{},404);
    }
    // Las órdenes solo se aceptan desde nuestro propio panel
    if(req.method!=='POST'||req.headers['x-radio']!=='1') return json(res,{error:'No permitido'},403);
    if(/^\/rtc(-host)?\//.test(p)){
      const [code,r]=sala(p.split('/')[2],JSON.parse((await body(req,1e5)).toString()),p.startsWith('/rtc-host/'),db.clave);
      return json(res,r,code);
    }
    if(p==='/api/directo/audio'){
      const b=await body(req,1e6); if(!live) return json(res,{error:'No hay directo'},409);
      live.last=Date.now();send(b);if(grab) fs.appendFileSync(grab,b);return json(res,{ok:1});
    }
    if(p==='/api/subir'){
      const n=path.basename(u.searchParams.get('nombre')||'');
      if(!/\.(mp3|jpe?g|png|webp)$/i.test(n)) return json(res,{error:'Solo MP3 o imágenes'},400);
      const dir=carpetaSubida(u.searchParams.get('carpeta')||'');fs.mkdirSync(dir,{recursive:true});
      fs.writeFileSync(path.join(dir,n),await body(req,50e6));if(/\.mp3$/i.test(n)) procesar(path.join(dir,n));return json(res,{ok:1});
    }
    const d=JSON.parse((await body(req,1e5)).toString()||'{}');
    if(p==='/api/auto'){db.auto=!!d.auto;save()}
    else if(p==='/api/saltar') next();
    else if(p==='/api/cola'){ if(songs().includes(d.nombre)) queue.push(d.nombre) }
    else if(p==='/api/cola/quitar'){
      if(!Number.isInteger(d.indice)||d.indice<0||d.indice>=queue.length) return json(res,{error:'Posición no válida'},400);
      queue.splice(d.indice,1);
    }
    else if(p==='/api/cola/vaciar') queue=[];
    else if(p==='/api/directo'){
      live=d.on?{titulo:String(d.titulo||activo()?.titulo||'En directo'),last:Date.now()}:null;
      grab=live?path.join(GRA,new Date().toISOString().slice(0,16).replace(/:/g,'-')+' '+live.titulo.replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,40)+'.mp3'):null;
    }
    else if(p==='/api/hablando') hablando=Array.isArray(d.lista)?d.lista.slice(0,8):[];
    else if(p==='/api/chat'){const t=String(d.texto||'').trim().slice(0,200);if(t) chat=[...chat,{nombre:String(d.nombre||'Oyente').slice(0,30),texto:t,peticion:!!d.peticion}].slice(-40)}
    else if(p==='/api/reaccion'){if(['🔥','❤️','👏','😂'].includes(d.e)) reacciones=[...reacciones,{id:++nr,e:d.e}].slice(-20)}
    else if(p==='/api/video'){const id=String(d.id||''),dur=Math.round(d.dur);if(!/^[\w-]{11}$/.test(id)||!(dur>0))return json(res,{error:'Vídeo no válido'},400);db.videos=[...(db.videos||[]).filter(v=>v.id!==id),{id,dur,titulo:String(d.titulo||id).slice(0,100)}];save()}
    else if(p==='/api/video/quitar'){db.videos=(db.videos||[]).filter(v=>v.id!==d.id);save()}
    else if(p==='/api/fuente'){db.fuente=d.fuente==='youtube'?'youtube':'mp3';save()}
    else if(p==='/api/borrar'){
      const item=biblioteca().find(x=>x.carpeta===d.carpeta&&x.nombre===d.nombre);
      if(!item) return json(res,{error:'No existe'},404);
      const dir=item.carpeta==='jingles'?JIN:path.join(MUS,item.carpeta),base=item.nombre.replace(/\.mp3$/i,'');
      for(const f of [item.nombre,...['jpg','jpeg','png','webp'].map(e=>base+'.'+e)]) if(base!=='logo'||f===item.nombre) fs.rmSync(path.join(dir,f),{force:true});
      queue=queue.filter(n=>n!==item.nombre);if(current===item.nombre&&dirActual===dir) next();
    }
    else if(p==='/api/voto'){const ip=req.headers['x-forwarded-for']||req.socket.remoteAddress,k=new Date().toDateString()+ip+d.id,x=(db.top||[]).find(x=>x.id===d.id);
      if(!x) return json(res,{error:'No existe'},404);if(votados.has(k)) return json(res,{error:'Ya has votado hoy por esta canción'},429);votados.add(k);x.votos++;save()}
    else if(p==='/api/web'){for(const c of ['artistas','top','noticias']) if(Array.isArray(d[c])) db[c]=d[c].slice(0,60);if(typeof d.aviso==='string') db.aviso=d.aviso.slice(0,160);save()}
    else if(p==='/api/jingles'){db.jingleCada=Math.max(0,parseInt(d.cada)||0);save()}
    else if(p==='/api/programas'){db.programas=Array.isArray(d.programas)?d.programas:[];save()}
    else if(p==='/api/nombre'){db.nombre=String(d.nombre||'Mi Radio');save()}
    else return json(res,{error:'No existe'},404);
    json(res,state());
  }catch(e){if(!res.headersSent) json(res,{error:e.message},500)}
}).listen(PORT,'127.0.0.1',()=>console.log(`Radio:   http://localhost:${PORT}\nControl: http://localhost:${PORT}/control`));

// Puerta de invitados: SOLO la sala. Es el único puerto que se publica en internet.
http.createServer(async(req,res)=>{
  try{
    const p=new URL(req.url,'http://x').pathname;
    if(p==='/sala') return file(res,path.join(__dirname,'public/sala.html'),'text/html; charset=utf-8');
    if(req.method==='POST'&&p.startsWith('/rtc/')){
      const [code,r]=sala(p.slice(5),JSON.parse((await body(req,1e5)).toString()),false,db.clave);
      return json(res,r,code);
    }
    json(res,{error:'No existe'},404);
  }catch(e){if(!res.headersSent) json(res,{error:'Petición no válida'},400)}
}).listen(PORT+1,'127.0.0.1');

(async()=>{if(SB&&KEY){try{const f=await(await sb('estado?id=eq.radio&select=datos')).json();if(f[0])db={...db,...f[0].datos};cargado=true;save();console.log('Supabase conectado')}catch(e){console.error(e.message+' (se usan los datos locales)')}}})();
