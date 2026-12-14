/* A local texture atlas: no downloads, no player information. Every face is
   printed at the same resolution and sampled with mipmaps by the 3D renderer. */
(function () {
  'use strict';
  // Only the free set is bundled. The shop resolves the active styles.
  const base={
    back:{kind:'back',id:'spade',name:'墨金',top:'#213044',bottom:'#101924',trim:'#ddb86e',
      stamp:'M72 71C60 86 43 93 43 108C43 124 61 129 69 117Q68 130 60 136H84Q76 130 75 117C83 129 101 124 101 108C101 93 84 86 72 71Z M72 25l4 6-4 6-4-6z M72 173l4 6-4 6-4-6z'},
    felt:{kind:'felt',id:'jade',name:'翡翠绿',edge:'#052a26',light:'#0b634b',rail:'#285143'},
    face:{kind:'face',id:'ivory',name:'象牙白',top:'#fffefa',bottom:'#f3efe4',trim:'#abb39d',black:'#122634',red:'#c43243'},
    chip:{kind:'chip',id:'classic',name:'经典花棱',red:'#c03942',blue:'#24619e',gold:'#d18c28',black:'#273348',green:'#168775',spot:'#fcfaf1',trim:'#dbad5d'}
  };
  function artwork(c,item,w,h){
    if(item.image)c.drawImage(item.image,0,0,w,h);
    for(const layer of item.layers||[]){
      const path=new Path2D(layer.d);
      if(layer.fill){c.fillStyle=layer.fill;c.fill(path);}
      if(layer.stroke){c.strokeStyle=layer.stroke;c.lineWidth=layer.width;c.stroke(path);}
    }
  }
  function surface(item){
    const canvas=document.createElement('canvas'),felt=item.kind==='felt';
    const chip=item.kind==='chip';
    const w=canvas.width=felt?1024:chip?192:144,h=canvas.height=felt?488:chip?192:210;
    const c=canvas.getContext('2d');
    if(felt||chip){
      artwork(c,item,w,h);
      return canvas;
    }
    const gradient=c.createLinearGradient(0,0,0,h);
    gradient.addColorStop(0,item.top);gradient.addColorStop(1,item.bottom);
    if(item.mid)gradient.addColorStop(.5,item.mid);
    c.fillStyle=gradient;c.fillRect(0,0,w,h);
    const back=item.kind==='back';
    c.save();c.beginPath();c.roundRect(10,10,124,190,6);c.clip();
    artwork(c,item,w,h);
    if(back&&!item.layers?.length&&!item.image&&item.stamp){
      c.fillStyle=item.trim;c.fill(new Path2D(item.stamp));
    }
    c.restore();
    c.strokeStyle=item.trim;c.lineWidth=back?4:2;
    c.beginPath();c.roundRect(4,4,136,202,10);c.stroke();
    if(back&&item!==base.back){
      c.lineWidth=1.5;c.beginPath();c.roundRect(10,10,124,190,6);c.stroke();
    }
    return canvas;
  }
  for(const skin of Object.values(base))skin.price=0;
  // Share the actual rank, suit and paper printing with the shop preview.
  function printFace(c,paper,face,r,s,red){
    c.drawImage(paper,0,0);
    c.fillStyle=red?face.red:face.black;
    c.textAlign='center';
    c.font='bold 83px Georgia, "Times New Roman", serif';
    c.fillText(r,72,80,121);
    c.font='96px "Segoe UI Symbol", "Apple Symbols", serif';
    const metrics=c.measureText(s);
    c.fillText(s,72,149+(metrics.actualBoundingBoxAscent-metrics.actualBoundingBoxDescent)/2);
    c.strokeStyle=face.trim;
    c.beginPath();c.moveTo(16,100);c.lineTo(30,100);c.moveTo(114,100);c.lineTo(128,100);c.stroke();
  }
  // Five colours share one centre print. Keep only live/preview items reachable.
  const chipCache=new WeakMap();
  function chipSet(item){
    if(chipCache.has(item))return chipCache.get(item);
    const colors=[item.red,item.blue,item.gold,item.black,item.green];
    const faces=colors.map(color=>{
      const disc=document.createElement('canvas');
      disc.width=disc.height=192;
      const c=disc.getContext('2d');
      const ring=(radius,ink,width)=>{
        c.beginPath();c.arc(0,0,radius,0,Math.PI*2);
        c.strokeStyle=ink;c.lineWidth=width;c.stroke();
      };
      c.translate(96,96);
      c.fillStyle=color;c.fillRect(-96,-96,192,192);
      for(let i=0;i<8;i++){
        c.fillStyle=item.spot;c.fillRect(-13,-98,26,25);
        c.fillStyle=item.trim;c.fillRect(18,-96,5,21);
        c.rotate(Math.PI/4);
      }
      ring(92,'#ffffff60',2);ring(68,item.spot,4);
      c.setLineDash([4,7]);ring(62,item.trim,3);c.setLineDash([]);
      ring(56,item.trim,2);
      if(item.canvas)c.drawImage(item.canvas,-96,-96);
      else if(item.stamp){
        c.save();c.translate(-96,-96);c.fillStyle=item.spot;c.fill(new Path2D(item.stamp));c.restore();
      }else{
        const petal=new Path2D('M0 0 Q-15 -34 0 -46 Q15 -34 0 0');
        c.fillStyle=item.spot;
        for(let i=0;i<8;i++){c.fill(petal);c.rotate(Math.PI/4);}
        ring(6,item.trim,5);
      }
      const light=c.createLinearGradient(-35,-96,35,96);
      light.addColorStop(0,'#fff9dd39');light.addColorStop(.44,'#fffef700');light.addColorStop(1,'#0d0e2360');
      c.fillStyle=light;c.fillRect(-96,-96,192,192);
      return disc;
    });
    const set={colors,faces};
    chipCache.set(item,set);
    return set;
  }
  window.RiverArt={base,surface,printFace,chipSet};
  window.RiverPrint = function printAtlas() {
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = 2048;
    let c = sheet.getContext('2d');
    const rects = {};
    const tau = Math.PI * 2;
    function tile(key, x, y, w, h, paint) {
      rects[key] = [(x + .5) / 2048, (y + .5) / 2048, (w - 1) / 2048, (h - 1) / 2048];
      c.save();
      c.translate(x, y);
      c.beginPath(); c.rect(0, 0, w, h); c.clip();
      paint(w, h);
      c.restore();
    }
    function line(x, y, u, v) {
      c.beginPath(); c.moveTo(x, y); c.lineTo(u, v); c.stroke();
    }
    function circle(r, fill) {
      c.beginPath(); c.arc(0, 0, r, 0, tau);
      if (fill) { c.fillStyle = fill; c.fill(); } else c.stroke();
    }
    function motif(x, y, size, color) {
      c.save(); c.translate(x, y); c.scale(size, size);
      c.fillStyle = color;
      const petal = new Path2D('M0 0 Q-12 -32 0 -66 Q12 -32 0 0');
      for (let i = -3; i <= 3; i++) {
        c.save(); c.rotate(i * .3927); c.scale(1, 1 - Math.abs(i) * .1);
        c.fill(petal); c.restore();
      }
      circle(4, color); c.restore();
    }
    const ivory = '#fcfaf1', foil = '#dbad5d';
    const suits = ['♠','♥','♣','♦'];
    const ranks = ['2','3','4','5','6','7','8','9','10','J','Q','K','A'];
    function faces(face){
      const paper=face.canvas||surface(face);
      suits.forEach((s,row)=>ranks.forEach((r,col)=>{
        tile(row*13+col,col*156+6,row*222+6,144,210,()=>{
          printFace(c,paper,face,r,s,row%2);
        });
      }));
    }
    // Reprint only the face rows when changing the paper or ink.
    function faceRows(face){
      const rows=document.createElement('canvas');
      rows.width=2048;rows.height=888;
      c=rows.getContext('2d');faces(face);c=null;
      return rows;
    }
    const {back,face,felt,chip}=window.RiverLooks.current;
    faces(face);
    tile('back',6,1550,144,210,()=>c.drawImage(back.canvas||surface(back),0,0));
    if(felt.canvas)c.drawImage(felt.canvas,256,1550);
    chipSet(chip).faces.forEach((disc,i)=>tile('chip'+i,168+i*212,900,192,192,()=>c.drawImage(disc,0,0)));
    tile('button', 1240,900,192,192, () => {
      c.translate(96,96); c.fillStyle = ivory; c.fillRect(-96,-96,192,192);
      c.strokeStyle='#815232'; c.lineWidth=7; circle(81);
      c.fillStyle='#24140a'; c.textAlign='center'; c.font='bold 122px Georgia, serif'; c.fillText('D',0,42);
    });
    tile('house', 12,1130, 1520,400, (w,h) => {
      c.translate(w / 2, 0); c.strokeStyle = c.fillStyle = foil;
      c.lineWidth = 3;
      c.beginPath();c.arc(0,81,48,Math.PI,2*Math.PI);c.fill();
      line(-178,84,178,84);line(-59,100,34,100);line(-18,116,45,116);line(-20,130,14,130);
      c.textAlign='center'; c.font='132px Georgia, "Times New Roman", serif';
      const title='THE RIVER';
      [...title].forEach((letter,i)=>c.fillText(letter,(i-4)*121,276));
      c.font='48px Georgia, serif'; c.fillText('♠',0,354);
    });
    tile('flourish', 1556,1130,460,400, (w,h) => {
      c.translate(w / 2, h/2); c.strokeStyle=foil; c.lineWidth=3;
      for(let i=0;i<2;i++){
        for(let j=0;j<3;j++){
          const x=136+j*18;
          c.beginPath();c.moveTo(-x,0);c.lineTo(0,-x);c.lineTo(x,0);c.stroke();
        }
        for(let j=-8;j<=8;j++)line(j*14,-118+Math.abs(j)*14,j*9,-65+Math.abs(j)*9);
        c.rotate(Math.PI);
      }
      circle(70,'#0f4039');circle(70);motif(0,32,1.35,foil);
    });
    return {sheet,rects,faceRows};
  };
})();
