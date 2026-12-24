let yp,listo=false,vid='';
window.onYouTubeIframeAPIReady=()=>{yp=new YT.Player('ytp',{width:'100%',height:'100%',playerVars:{playsinline:1},events:{onReady:()=>listo=true}})};
function videoRadio(s,activo){const on=s.fuente==='youtube'&&!s.live&&!!s.video;caja.hidden=!on;if(!listo)return on;
if(!on||!activo){if(vid){yp.stopVideo();vid=''}return on}
if(vid!==s.video.id){vid=s.video.id;yp.loadVideoById({videoId:vid,startSeconds:s.video.seg})}else if(yp.getPlayerState()===1&&Math.abs(yp.getCurrentTime()-s.video.seg)>8)yp.seekTo(s.video.seg,true);return on}
document.head.append(Object.assign(document.createElement('script'),{src:'https://www.youtube.com/iframe_api'}));
