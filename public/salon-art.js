/* A local texture atlas: no downloads, no player information. Every face is
   printed at the same resolution and sampled with mipmaps by the 3D renderer. */
(function () {
  'use strict';
  // The thumbnail, 2D deck and GPU atlas share the same 144 × 210 print.
  const backs = [
    {id:'spade', name:'墨金', top:'#213044', bottom:'#101924', trim:'#ddb86e'},
    {id:'ruby', name:'红钻', top:'#a63143', bottom:'#671123', trim:'#ffe2a0'},
    {id:'tide', name:'潮汐', top:'#195382', bottom:'#0d264c', trim:'#b8e6f6'},
    {id:'bamboo', name:'竹影', top:'#207664', bottom:'#063e39', trim:'#f0df9d'},
    {id:'moon', name:'弦月', top:'#534376', bottom:'#251c41', trim:'#ffda95'},
    {id:'river', name:'落日', top:'#124568', bottom:'#123545', trim:'#dfb361'}
  ];
  const felts = [
    {id:'jade', name:'翡翠绿', edge:'#052a26', light:'#0b634b', rail:'#285143'},
    {id:'ocean', name:'深海蓝', edge:'#091e38', light:'#175985', rail:'#203d59'},
    {id:'claret', name:'勃艮第', edge:'#350f1b', light:'#892d42', rail:'#532533'},
    {id:'plum', name:'暮烟紫', edge:'#211932', light:'#604a81', rail:'#403353'},
    {id:'slate', name:'曜石黑', edge:'#111416', light:'#39424b', rail:'#33383d'}
  ];
  function printBack(c, back) {
    const fill = (d,color) => {c.fillStyle=color;c.fill(new Path2D(d));};
    const stroke = (d,color,width) => {c.strokeStyle=color;c.lineWidth=width;c.stroke(new Path2D(d));};
    const disc = (x,y,r,color) => {
      c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fillStyle=color;c.fill();
    };
    const {id,top,bottom,trim}=back;
    const sky=c.createLinearGradient(0,0,0,210);
    sky.addColorStop(0,top);sky.addColorStop(1,bottom);
    if(id==='river')sky.addColorStop(.5,'#288986');
    c.fillStyle=sky;c.fillRect(0,0,144,210);
    c.save();
    c.beginPath();c.roundRect(10,10,124,190,6);c.clip();
    if(id==='spade'){
      fill('M72 71C60 86 43 93 43 108C43 124 61 129 69 117Q68 130 60 136H84Q76 130 75 117C83 129 101 124 101 108C101 93 84 86 72 71Z',trim);
      fill('M72 25l4 6-4 6-4-6z M72 173l4 6-4 6-4-6z',trim);
    }else if(id==='ruby'){
      for(let x=-144;x<=288;x+=24){
        stroke('M'+x+' 0l168 210m-168 0l168-210','#f3be824f',2);
      }
      fill('M72 53L113 105L72 157L31 105Z',trim);
      fill('M72 60L107 105L72 150L37 105Z','#80152d');
      fill('M72 77L92 105L72 133L52 105Z',trim);
      fill('M72 77L92 105L72 105L52 105Z','#fff2cb');
    }else if(id==='tide'){
      disc(72,72,24,'#f1d496');
      for(let y=0;y<13;y++){
        const line='M0 '+(93+y*10)+'q18 -14 36 0t36 0t36 0t36 0';
        if(!y)fill(line+'V210H0Z','#103965');
        stroke(line, y%3===0?trim:'#5faabe',y%3===0?3:1.5);
      }
    }else if(id==='bamboo'){
      disc(89,64,28,'#f3d780');
      stroke('M18 208L56 0M24 163l56-54M41 86L87 53','#103f34',6);
      stroke('M46 48l13 3M32 111l14 3M20 172l14 3',trim,3);
      fill('M76 109Q105 96 133 111Q115 119 76 109 M76 109Q92 71 124 68Q113 90 76 109 M76 109Q112 122 116 160Q96 149 76 109 M55 130Q78 145 74 182Q61 168 55 130',trim);
      fill('M66 68Q88 22 124 27Q97 48 66 68 M62 70Q91 48 127 61Q101 75 62 70 M58 71Q63 32 49 13Q44 42 58 71','#0b4639');
    }else if(id==='moon'){
      fill('M76 60A45 45 0 1 0 114 121C64 143 36 88 76 60Z',trim);
      for(const [x,y,r] of [[91,100,15],[51,46,7],[98,164,8],[111,80,5],[42,151,4]]){
        c.save();c.translate(x,y);c.scale(r/10,r/10);
        fill('M0 -13Q1 -2 10 0Q1 2 0 13Q-1 2 -10 0Q-1 -2 0 -13','#fff0c8');c.restore();
      }
    }else if(id==='river'){
      disc(72,78,21,'#ffb64e');
      fill('M0 112 Q55 68 111 96 L144 97 V210 H0Z','#63b59e');
      fill('M0 105 Q49 117 78 99 T144 82 V210 H0Z','#126468');
      fill('M0 87 Q50 95 92 107 T144 113 V210 H0Z','#102f41');
      stroke('M18 115h108 M50 121h44 M60 126h38 M60 131h32 M54 136h26 M56 141h20 M67 146h14','#f6c568',2);
      fill('M72 167c-4 4-9 7-9 11 0 4 5 6 8 2l-3 5h8l-3-5c3 4 8 2 8-2 0-4-5-7-9-11Z','#e6ae53');
    }
    c.restore();
    c.strokeStyle=trim;c.lineWidth=4;c.beginPath();c.roundRect(4,4,136,202,10);c.stroke();
    if(id!=='spade'){
      c.lineWidth=1.5;c.beginPath();c.roundRect(10,10,124,190,6);c.stroke();
    }
  }
  window.RiverArt={backs,felts,printBack};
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
    // Keep all prints on the unused bottom row. Switching only changes UVs.
    backs.forEach((back,i)=>tile('back-'+back.id,6+i*156,1550,144,210,()=>printBack(c,back)));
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
