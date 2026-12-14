// A static sample hand, independent of the live game and WebGL scene.
(function(){
  'use strict';
  const {surface,printFace}=window.RiverArt;
  function drawPreview(canvas,{felt,face,back,chip},kind){
    const c=canvas.getContext('2d');
    c.clearRect(0,0,960,660);
    const oval=(inset,radius=224)=>{
      c.beginPath();
      c.roundRect(inset,inset,960-2*inset,660-2*inset,radius-inset);
    };
    function border(inset,color,width=2){
      oval(inset);c.strokeStyle=color;c.lineWidth=width;c.stroke();
    }
    c.save();
    oval(6);c.fillStyle=felt.rail;c.fill();
    const leather=c.createLinearGradient(0,6,0,654);
    leather.addColorStop(0,'#fff2bc44');leather.addColorStop(.45,'#39200922');leather.addColorStop(1,'#10070088');
    c.fillStyle=leather;c.fill();
    border(7,'#e1b26d',3);border(13,'#17120888',3);
    c.setLineDash([7,7]);border(23,'#ffe1a285');c.setLineDash([]);
    const cloth=c.createRadialGradient(445,256,30,480,350,490);
    cloth.addColorStop(0,felt.light);cloth.addColorStop(1,felt.edge);
    oval(34);c.fillStyle=cloth;c.fill();c.clip();
    if(felt.canvas){
      c.globalAlpha=.6;c.drawImage(felt.canvas,34,34,892,592);c.globalAlpha=1;
    }
    c.shadowColor='#000a';c.shadowBlur=24;border(30,'#110f0eaa',14);
    c.shadowBlur=0;border(36,'#cea65c');border(58,'#f4cf7b78');
    c.restore();

    const paper=face.canvas||surface(face),reverse=back.canvas||surface(back);
    function card(x,y,w,angle,rank,suit,red){
      c.save();c.translate(x,y);c.rotate(angle);
      c.scale(w/144,w/144);c.translate(-72,-105);
      c.beginPath();c.roundRect(0,0,144,210,11);
      c.shadowColor='#020908aa';c.shadowBlur=15;c.shadowOffsetY=10;
      c.fillStyle=rank?face.bottom:back.bottom;c.fill();
      c.shadowBlur=c.shadowOffsetY=0;c.clip();
      if(rank)printFace(c,paper,face,rank,suit,red);
      else c.drawImage(reverse,0,0);
      c.restore();
    }
    const {faces,colors}=window.RiverArt.chipSet(chip);
    function chips(x,y,index,count,r=39){
      c.save();c.translate(x,y);c.scale(r/96,r/96*.84);
      c.shadowColor='#0009';c.shadowBlur=13;c.shadowOffsetY=7;
      for(let n=0;n<count;n++){
        c.beginPath();c.arc(0,0,96,0,Math.PI*2);c.fillStyle=colors[index];c.fill();
        c.shadowBlur=c.shadowOffsetY=0;
        c.setLineDash([26,41.54]);c.lineWidth=20;c.strokeStyle=chip.spot;
        c.beginPath();c.arc(0,0,86,0,Math.PI*2);c.stroke();c.setLineDash([]);
        c.strokeStyle='#110b18aa';c.lineWidth=3;
        c.beginPath();c.arc(0,0,96,0,Math.PI*2);c.stroke();
        if(n<count-1)c.translate(0,-15);
      }
      c.clip();c.drawImage(faces[index],-96,-96);c.restore();
    }
    c.save();
    c.fillStyle='#f7d698bd';c.textAlign='center';c.font='26px Georgia,serif';
    c.fillText('T H E   R I V E R',480,128);
    c.strokeStyle='#f7d69875';c.lineWidth=2;c.beginPath();
    c.moveTo(284,119);c.lineTo(350,119);c.moveTo(610,119);c.lineTo(676,119);c.stroke();
    c.restore();
    if(kind==='chip'){
      chips(290,305,1,5,94);chips(490,284,3,4,94);chips(690,306,4,3,94);
      chips(372,461,0,3,112);chips(598,458,2,2,112);
      return;
    }
    if(kind==='back'){
      card(290,340,182,-.22,'K','♠');
      card(468,320,211,-.035);
      card(663,335,190,.16);
    }else if(kind==='face'){
      card(278,334,183,-.14);
      card(479,318,198,0,'A','♥',true);
      card(682,334,183,.14,'K','♠');
    }else{
      card(344,332,116,-.16);
      card(466,314,124,-.03,'A','♥',true);
      card(606,332,116,.12,'K','♠');
    }
    const y=kind==='felt'?509:552;
    chips(430,y,0,4);chips(509,y-8,1,2);chips(555,y+6,2,1);
  }
  window.RiverArt.drawPreview=drawPreview;
})();
