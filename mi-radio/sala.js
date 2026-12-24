// Señalización de la llamada. El audio viaja directo entre navegadores (WebRTC).
const crypto=require('crypto');
const gente=new Map();
const limpiar=()=>{for(const [id,p] of gente) if(Date.now()-p.visto>20000) gente.delete(id)};
const lista=()=>[...gente].filter(([,p])=>p.ok).map(([id,p])=>({id,nombre:p.nombre,host:p.host}));
module.exports=(accion,d,host,clave)=>{
  limpiar();
  if(!host&&d.clave!==clave) return [403,{error:'Enlace no válido'}];
  if(accion==='entrar'){
    if(gente.size>=8) return [409,{error:'La sala está llena'}];
    const id=crypto.randomUUID(),otros=lista();
    gente.set(id,{nombre:String(d.nombre||'Invitado').slice(0,30),host,ok:host,visto:Date.now(),buzon:[]});
    return [200,{id,otros,espera:!host}];
  }
  const yo=gente.get(d.id);
  if(!yo) return [410,{error:'Has salido de la sala'}];
  yo.visto=Date.now();
  if(accion==='salir'){gente.delete(d.id);return [200,{}]}
  if(!yo.ok) return [200,{espera:true,msgs:[],gente:[]}];
  if(accion==='admitir'&&host){const q=gente.get(d.quien);if(q){q.ok=true;q.nuevo=true}return [200,{}]}
  if(accion==='enviar'){const q=gente.get(d.para);if(q?.ok) q.buzon.push({de:d.id,sdp:d.sdp});return [200,{}]}
  if(accion==='leer') {const nuevo=yo.nuevo;yo.nuevo=false;
    return [200,{msgs:yo.buzon.splice(0),gente:lista(),otros:nuevo?lista().filter(p=>p.id!==d.id):null,
      cola:host?[...gente].filter(([,p])=>!p.ok).map(([id,p])=>({id,nombre:p.nombre})):[]}]}
  if(accion==='salir'){gente.delete(d.id);return [200,{}]}
  if(accion==='expulsar'&&host){gente.delete(d.quien);return [200,{}]}
  return [404,{error:'No existe'}];
};
