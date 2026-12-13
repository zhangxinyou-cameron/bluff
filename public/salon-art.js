/* A local texture atlas: no downloads, no player information. Every face is
   printed at the same resolution and sampled with mipmaps by the 3D renderer. */
(function () {
  'use strict';
  window.RiverPrint = function printAtlas() {
    const sheet = document.createElement('canvas');
    sheet.width = sheet.height = 2048;
    const c = sheet.getContext('2d');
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
    function gradient(x, y, ...stops) {
      const g = c.createLinearGradient(0, 0, x, y);
      stops.forEach((col, i) => g.addColorStop(i / (stops.length - 1), col));
      return g;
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
    suits.forEach((s, row) => ranks.forEach((r, col) => {
      tile(row * 13 + col, col * 156 + 6, row * 222 + 6, 144, 210, (w, h) => {
        const ink = row % 2 ? '#c43243' : '#122634';
        c.fillStyle = gradient(50, h, '#fffefa', ivory, '#f3efe4');
        c.fillRect(0, 0, w, h);
        c.strokeStyle = '#a7ac956b'; c.lineWidth = 2;
        c.beginPath(); c.roundRect(6, 6, w-12, h-12, 9); c.stroke();
        c.textAlign = 'center'; c.fillStyle = ink;
        c.font = 'bold 83px Georgia, "Times New Roman", serif';
        c.fillText(r, 72, 80, 121);
        c.font = '96px "Segoe UI Symbol", "Apple Symbols", serif';
        const metrics = c.measureText(s);
        c.fillText(s, 72, 149 + (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2);
        c.strokeStyle = '#abb39d'; line(16, 100, 30, 100); line(114,100,128,100);
      });
    }));
    tile('back', 6, 894, 144, 210, (w, h) => {
      // A low sun over overlapping river banks. The marks are large enough
      // to read on a phone and use the same ink as the house stamp.
      c.fillStyle = gradient(0, h, '#124568','#288986','#123545');
      c.fillRect(0,0,w,h);
      c.save();c.translate(72,78);circle(21,'#ffb64e');c.restore();
      for (const [color,d] of [
        ['#63b59e','M0 112 Q55 68 111 96 L144 97 V210 H0Z'],
        ['#126468','M0 105 Q49 117 78 99 T144 82 V210 H0Z'],
        ['#102f41','M0 87 Q50 95 92 107 T144 113 V210 H0Z']
      ]) {c.fillStyle=color;c.fill(new Path2D(d));}
      c.strokeStyle='#f6c568';c.lineWidth=2;
      line(18,115,126,115);
      for(let i=0;i<6;i++){
        const x=72+Math.sin(i*1.3)*7, r=22-i*3;
        line(x-r,121+i*5,x+r,121+i*5);
      }
      c.lineWidth=4;c.strokeStyle='#dfb361';
      c.beginPath();c.roundRect(4,4,w-8,h-8,10);c.stroke();
      c.lineWidth=1.5;c.strokeStyle='#ffdc8c';
      c.beginPath();c.roundRect(10,10,w-20,h-20,6);c.stroke();
      c.fillStyle='#e6ae53';c.font='21px Georgia,serif';c.textAlign='center';
      c.fillText('♠',72,183);
    });
    const palette = ['#c03942','#24619e','#d18c28','#273348','#168775'];
    palette.forEach((col, i) => tile('chip'+i, 168 + i*212, 900, 192, 192, () => {
      c.translate(96,96); c.fillStyle = col; c.fillRect(-96,-96,192,192);
      for(let j=0;j<8;j++) {
        c.fillStyle = ivory; c.fillRect(-13,-98,26,26);
        c.fillStyle = foil; c.fillRect(19,-96,5,22);
        c.rotate(tau/8);
      }
      c.strokeStyle = '#fff6cc'; c.lineWidth = 4; circle(68);
      c.strokeStyle = foil; c.lineWidth = 3; circle(56);
      c.setLineDash([4,7]); circle(62); c.setLineDash([]);
      motif(0,24,1,ivory);
      c.fillStyle = gradient(0, 100, '#ffffff13','#11111b48'); c.fillRect(-96,-96,192,192);
    }));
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
    tile('crema',1454,900,192,192,()=>{
      c.translate(96,96);
      const coffee=c.createRadialGradient(0,0,4,0,0,96);
      coffee.addColorStop(0,'#bf7540'); coffee.addColorStop(.77,'#a55729');
      coffee.addColorStop(.93,'#e1a564'); coffee.addColorStop(1,'#693416');
      c.fillStyle=coffee;c.fillRect(-96,-96,192,192);
      c.rotate(-.35);c.fillStyle='#fff1ce';
      for(const s of [-1,1]){
        c.save();c.scale(s,1);
        for(let j=0;j<5;j++) {
          c.beginPath();c.moveTo(0,52-j*19);
          c.quadraticCurveTo(50-j*6,42-j*18,60-j*7,-23-j*8);
          c.quadraticCurveTo(41-j*6,6-j*11,0,23-j*15);
          c.fill();
        }
        c.restore();
      }
      c.strokeStyle='#fff4d9';c.lineWidth=6;line(0,-52,0,69);
    });
    return {sheet,rects,palette};
  };
})();
