/* Perspective tabletop. Two batches: a lathed rail and cloth rebuilt only
   on camera changes, plus moveable solids (cards, shoe, chips and button).
   Coordinates are CSS pixels on the centre plane. +Y points towards the
   viewer, +Z is height. DOM labels use the inverse of this same projection. */
(function () {
  'use strict';
  const vertex = `#version 300 es
  layout(location=0) in vec3 point;
  layout(location=1) in vec2 uv;
  layout(location=2) in vec4 color;
  layout(location=3) in float surface;
  uniform vec4 lens;
  uniform vec2 frame;
  out vec2 st;
  out vec4 tint;
  flat out int material;
  void main(){
    float q=dot(point.yz,lens.yx)/lens.z;
    float w=1.-q;
    float y=dot(point.yz,vec2(lens.x,-lens.y));
    gl_Position=vec4(2.*point.x/frame.x,(1.-2.*lens.w/frame.y)*w-2.*y/frame.y,-q,w);
    st=uv; tint=color; material=int(surface);
  }`;
  const fragment = `#version 300 es
  precision highp float;
  in vec2 st;
  in vec4 tint;
  flat in int material;
  uniform sampler2D atlas;
  uniform vec3 feltEdge, feltLight, leather;
  uniform bool patterned;
  out vec4 frag;
  float grain(vec2 p) {
    vec3 q=fract(p.xyx*vec3(.1031,.1030,.0973));
    q+=dot(q,q.yzx+33.33);
    return fract((q.x+q.y)*q.z)-.5;
  }
  void main(){
    vec4 c=tint;
    if(material==1) {
      c*=texture(atlas,st);
    } else if(material==2) {
      // Directional pool of light, fine two-tone wool, shade under the rail.
      float r=length(pow(abs(st),vec2(1.70)));
      float light=exp(-dot(st+vec2(.12,.08),st+vec2(.12,.08))*1.45);
      float weave=grain(gl_FragCoord.xy)*.027;
      vec3 cloth=mix(feltEdge,feltLight,light);
      if(patterned){
        vec4 printColor=texture(atlas,(vec2(768.,1794.)+st*vec2(511.,243.))/2048.);
        cloth=mix(cloth,printColor.rgb,printColor.a*.60);
      }
      cloth+=vec3(.062,.054,.012)*exp(-5.*dot(st+vec2(.46,.41),st+vec2(.46,.41)));
      c.rgb=cloth*(1.-smoothstep(.89,1.04,r)*.38)+weave;
    } else if(material==3) {
      float fiber=sin(st.y*2.3+sin(st.x*.033)*2.3+sin(st.x*.009+st.y*.8));
      c.rgb*=.94+.075*fiber+.11*grain(gl_FragCoord.xy);
    } else if(material==4) {
      c.rgb=c.rgb*leather+grain(gl_FragCoord.xy)*.032;
    } else if(material==5) {
      float d=length(max(abs(st)-vec2(.57,.54),0.));
      c.a*=1.-smoothstep(.10,.46,d);
    } else if(material==6) {
      float d=length(st);
      c.a*=1.-smoothstep(.58,1.,d);
    } else if(material==7) {
      float d=length(max(abs(st)-vec2(.78,.84),0.)*vec2(1.,1.4));
      c.a*=(.18+.82*smoothstep(.182,.20,d))*(1.-smoothstep(.20,.22,d));
    }
    if(c.a<.005) discard;
    frag=c;
  }`;
  const TAU = 2*Math.PI;
  const white = [1,1,1,1];
  const ink = [0,.018,.019,.58];
  const rgb = hex => [1,3,5].map(i=>parseInt(hex.slice(i,i+2),16)/255).concat(1);
  const tint = (c,s,a=c[3]) => [c[0]*s,c[1]*s,c[2]*s,a];
  const mix = (a,b,t)=>a+(b-a)*t;

  class Mesh {
    constructor(gl) {
      this.gl=gl;
      this.buffer=gl.createBuffer();
      this.data=new Float32Array(163840);
      this.used=0;
      this.vao=gl.createVertexArray();
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
      let offset=0;
      [3,2,4,1].forEach((size,i)=>{
        gl.enableVertexAttribArray(i);
        gl.vertexAttribPointer(i,size,gl.FLOAT,false,40,offset);
        offset+=size*4;
      });
    }
    vertex(p,u,v,c,m) {
      const k=this.used;
      if(k+10>this.data.length){
        const bigger=new Float32Array(this.data.length*2); bigger.set(this.data); this.data=bigger;
      }
      const a=this.data;
      a[k]=p[0];a[k+1]=p[1];a[k+2]=p[2];a[k+3]=u;a[k+4]=v;
      a[k+5]=c[0];a[k+6]=c[1];a[k+7]=c[2];a[k+8]=c[3];a[k+9]=m;
      this.used+=10;
    }
    quad(a,b,c,d,color,m=0,u=-1,v=-1,w=2,h=2,end=color) {
      this.vertex(a,u,v,color,m);this.vertex(b,u+w,v,color,m);this.vertex(c,u+w,v+h,end,m);
      this.vertex(c,u+w,v+h,end,m);this.vertex(d,u,v+h,end,m);this.vertex(a,u,v,color,m);
    }
    send(dynamic) {
      const gl=this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER,this.buffer);
      gl.bufferData(gl.ARRAY_BUFFER,this.data.subarray(0,this.used),dynamic?gl.DYNAMIC_DRAW:gl.STATIC_DRAW);
    }
    draw() {
      this.gl.bindVertexArray(this.vao);
      this.gl.drawArrays(this.gl.TRIANGLES,0,this.used/10);
    }
  }

  function camera(w,h,overhead) {
    const angle=(overhead ? 84 : w<h ? 64 : 48)*Math.PI/180;
    const sin=Math.sin(angle),cos=Math.cos(angle),f=Math.max(w*1.04,h*1.96);
    const oy=h*(.5-.115*cos);
    const rim=Math.min(w*.055,h*.058,43);
    const a=w*.472-rim, b=(h*.445-rim*1.10)/sin;
    return {w,h,sin,cos,f,oy,a,b,rim,
      // Locate the edge of the playing surface underneath the outermost
      // corner of each hand. Clearance also covers a fanned card's tilt.
      margin(x,side) {
        let low=0,high=h*.5;
        for(let i=0;i<10;i++){
          const d=(low+high)/2;
          const [u,v]=this.unproject(x,side?h-d:d);
          if(Math.abs(u/a)**(2/.59)+Math.abs(v/b)**(2/.59)<.964)high=d;
          else low=d;
        }
        return high;
      },
      unproject(x,y,z=0){
        const dy=y-oy;
        const Y=(dy+z*(cos-dy*sin/f))/(sin+dy*cos/f);
        const k=1-(Y*cos+z*sin)/f;
        return [(x-w*.5)*k,Y,z,k];
      }
    };
  }
  // Revolved porcelain, a rolled brass handle and a recessed coffee surface.
  // These are baked into the static buffer, away from the betting area.
  function espresso(mesh,cam,atlas) {
    const {w,h}=cam;
    const [x,y,,k]=cam.unproject(w*.808,h*.516);
    const r=Math.min(w*.025,h*.043)*k;
    const point=(i,s,z)=>[x+circle[i][0]*r*s,y+circle[i][1]*r*s,z*r+.4];
    const edge=rgb('#c69951'),whiteGlaze=rgb('#fff0d2'),green=rgb('#85c9b1'),dark=rgb('#195345');
    const lathe=[
      [0,0,dark],[1.4,.09,green],[1.62,.17,edge],[1.65,.24,edge],
      [1.56,.24,green],[1.45,.22,edge],[1.41,.22,green],[.76,.11,green],
      [.60,.12,dark],[.68,.18,edge],[.69,.27,dark],[.83,.41,green],
      [.94,.72,green],[1,1.14,green],[1.01,1.21,edge],[.99,1.25,whiteGlaze],
      [.917,1.24,whiteGlaze],[.895,1.21,edge],[.888,1.18,whiteGlaze],[.87,1.05,whiteGlaze]
    ];
    const shadow=(u,v)=>[x+r*(2.42*u+.23),y+r*(2.25*v+.22),.32];
    mesh.quad(shadow(-1,-1),shadow(1,-1),shadow(1,1),shadow(-1,1),[.02,.09,.06,.45],6);
    const uv=atlas.rects.crema;
    for(let i=0;i<32;i++){
      const [u,v]=circle[i];
      const light=.83+.22*(-u)-.13*v;
      const glint=Math.pow(Math.abs(u*.83-v*.55),32);
      for(let j=1;j<lathe.length;j++){
        const [a,b]=lathe[j-1],[s,z,col]=lathe[j];
        const polished=col===edge ? .26 : .11;
        const intensity=j===8 ? .52 : light+polished*glint;
        mesh.quad(point(i,a,b),point(i+1,a,b),point(i+1,s,z),point(i,s,z),
          tint(col,intensity*.86),0,-1,-1,2,2,tint(col,intensity));
      }
      mesh.vertex(point(i,0,1.05),uv[0]+uv[2]*.5,uv[1]+uv[3]*.5,white,1);
      for(const j of [i,i+1]){
        const t=circle[j];
        mesh.vertex(point(j,.87,1.05),uv[0]+uv[2]*(1+t[0])/2,uv[1]+uv[3]*(1+t[1])/2,white,1);
      }
      const handle=(j,t)=>[x+r*(1.13+(.51+t)*circle[j][0]),y+r*(.24+t)*circle[j][1],r*(.87+circle[j][1]*.2)+.4];
      mesh.quad(handle(i,-.085),handle(i+1,-.085),handle(i+1,.085),handle(i,.085),
        tint(edge,.71),0,-1,-1,2,2,tint(edge,1.45));
    }
  }

  function buildTable(mesh,cam,atlas,wings) {
    const {w,h,sin,rim,a,b}=cam;
    const shape=(t)=>Math.sign(t)*Math.pow(Math.abs(t),.59);
    const path=(t,offset,z)=>[(a+offset)*shape(Math.cos(t)),(b+offset/sin)*shape(Math.sin(t)),z];
    const steps=208;
    const rail = [
      // distance from felt, height, finish, upper and lower brightness
      [-.008,.00,'#0f261f',0,.72], [.025,.21,'#203b30',0,.91],
      [.048,.24,'#d6a654',0,1], [.065,.22,'#152c27',0,.8],
      [.11,.29,'#152f29',4,.98], [.17,.36,'#204436',4,1.08],
      [.26,.396,'#285143',4,1.02], [.36,.40,'#214438',4,1.04],
      [.425,.39,'#1b392f',4,1], [.49,.36,'#163429',4,.95],
      [.54,.32,'#122c25',4,.88], [.587,.23,'#0a201c',4,1],
      [.61,.20,'#aa763a',0,1], [.64,.20,'#64301c',3,1],
      [.71,.20,'#96572b',3,1], [.89,.17,'#844123',3,.97],
      [.95,.12,'#6f341d',3,.96], [.99,.00,'#552b19',3,.93],
      [1,-.28,'#492615',3,.78], [1,-.32,'#bb8842',0,.9],
      [.98,-.39,'#58301f',3,.82], [.92,-.58,'#23170e',0,.55]
    ];
    const colors=rail.map(r=>rgb(r[2]));
    let arc=0;
    for(let i=0;i<steps;i++){
      const t=TAU*i/steps, end=TAU*(i+1)/steps;
      const p=path(t,0,0), q=path(end,0,0);
      const len=Math.hypot(q[0]-p[0],q[1]-p[1]);
      mesh.vertex([0,0,0],0,0,white,2);
      mesh.vertex(p,p[0]/a,p[1]/b,white,2);
      mesh.vertex(q,q[0]/a,q[1]/b,white,2);
      const gain=.88+.13*Math.cos(t+1.9)+.09*Math.sin(t*3+.9);
      const glint=Math.pow(Math.abs(Math.cos(t+.6)),26)+.6*Math.pow(Math.abs(Math.sin(t-.23)),18);
      let left,right;
      rail.forEach(([offset,z,,m,s],j)=>{
        const l=path(t,offset*rim,z*rim),r=path(end,offset*rim,z*rim);
        if(j){
          const light=gain+.09*glint;
          mesh.quad(left,right,r,l,tint(colors[j],rail[j-1][4]*light),m,arc,(j-1)*2.5,len,2.5,tint(colors[j],s*light));
        }
        left=l;right=r;
      });
      const u=-.53*rim, v=u-1.1;
      mesh.quad(path(t,u,.08),path(end,u,.08),path(end,v,.08),path(t,v,.08),[.94,.74,.41,.43]);
      if(i%26===13) {
        for(let j=5;j<12;j++){
          const at=(k,ang)=>path(ang,rail[k][0]*rim,rail[k][1]*rim+.11);
          mesh.quad(at(j-1,t),at(j-1,t+.005),at(j,t+.005),at(j,t),[.045,.026,.014,.74]);
        }
      }
      // Rail stitching is spaced in world units rather than polar degrees.
      const stride=Math.max(3,rim*.123);
      for(let d=Math.ceil(arc/stride)*stride;d<arc+len;d+=stride) {
        const l=mix(t,end,(d-arc)/len),r=mix(t,end,(d-arc+stride*.53)/len);
        const at=(ang,k)=>path(ang,rim*k,.401*rim);
        mesh.quad(at(l,.395),at(r,.395),at(r,.416),at(l,.416),[.92,.71,.36,.54]);
      }
      arc+=len;
    }
    // Hand-printed house stamp on both wings, set flat into the felt.
    function mark(x,y,width,height,key,alpha){
      mesh.quad([x-width,y-height,.14],[x+width,y-height,.14],[x+width,y+height,.14],[x-width,y+height,.14],
        [1,1,1,alpha],1,...atlas.rects[key]);
    }
    if(!wings&&w>620&&h>390&&(w>h*1.52||w>940)) {
      espresso(mesh,cam,atlas);
    }else if(!wings&&w>h*1.05) {
      for(const s of [-1,1])mark(s*a*.748,h*.064/sin,Math.min(.061*w,.12*h),Math.min(.053*w,.105*h),'flourish',.43);
    }
    mesh.send(false);
  }

  const corners=[];
  for(let i=0;i<4;i++){
    for(let j=0;j<=4;j++){
      const t=(i+j/4-1)*Math.PI/2;
      const right=i===0||i===1, bottom=i===1||i===2;
      corners.push([(right ? .83 : -.83)+Math.cos(t)*.17,(bottom ? .88 : -.88)+Math.sin(t)*.12]);
    }
  }
  const circle=Array.from({length:33},(_,i)=>[Math.cos(i*TAU/32),Math.sin(i*TAU/32)]);

  window.RiverScene = function createScene(canvas){
    const gl=canvas.getContext('webgl2',{alpha:true,antialias:true,premultipliedAlpha:true,depth:true,powerPreference:'low-power'});
    if(!gl)return null;
    function compile(type,src) {
      const shader=gl.createShader(type);
      gl.shaderSource(shader,src);gl.compileShader(shader);
      if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));
      gl.attachShader(program,shader);gl.deleteShader(shader);
    }
    const program=gl.createProgram();
    compile(gl.VERTEX_SHADER,vertex);compile(gl.FRAGMENT_SHADER,fragment);
    gl.linkProgram(program);
    if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const lens=gl.getUniformLocation(program,'lens'),frame=gl.getUniformLocation(program,'frame');
    const feltEdge=gl.getUniformLocation(program,'feltEdge'),feltLight=gl.getUniformLocation(program,'feltLight');
    const leather=gl.getUniformLocation(program,'leather');
    const patterned=gl.getUniformLocation(program,'patterned');
    const baseRail=rgb(window.RiverArt.base.felt.rail);
    let currentFelt,currentBack=window.RiverLooks.current.back,currentFace=window.RiverLooks.current.face;
    const atlas=window.RiverPrint(),palette=atlas.palette.map(rgb);
    gl.bindTexture(gl.TEXTURE_2D,gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,atlas.sheet);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
    atlas.sheet.width=1;atlas.sheet.height=1;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA);
    const table=new Mesh(gl),items=new Mesh(gl);
    let cam;
    function resize(w,h,top,wings) {
      const dpr=Math.min(2,Math.max(1.25,window.devicePixelRatio||1),Math.sqrt(1800000/(w*h)));
      const cw=Math.round(w*dpr),ch=Math.round(h*dpr);
      if(canvas.width!==cw||canvas.height!==ch){canvas.width=cw;canvas.height=ch;}
      gl.viewport(0,0,cw,ch);
      cam=camera(w,h,top);
      gl.uniform4f(lens,cam.sin,cam.cos,cam.f,cam.oy);
      gl.uniform2f(frame,w,h);
      table.used=0;
      buildTable(table,cam,atlas,wings);
    }
    function patch(x,y,z,w,h,yaw,material,color,key) {
      const c=Math.cos(yaw),s=Math.sin(yaw);
      const point=(u,v)=>[x+u*w*c-v*h*s,y+u*w*s+v*h*c,z];
      const uv=key?atlas.rects[key]:[-1,-1,2,2];
      items.quad(point(-1,-1),point(1,-1),point(1,1),point(-1,1),color,material,...uv);
    }
    function stamp(sx,sy,width) {
      const [x,y,,k]=cam.unproject(sx,sy,.18);
      patch(x,y,.18,width*.5*k,width*.132*k,0,1,[1,1,1,.48],'house');
    }
    function slot(sx,sy,w,h) {
      const [x,y,,k]=cam.unproject(sx,sy,.21);
      patch(x,y,.21,w*k*.5,h*k*.5/cam.sin,0,7,[.91,.91,.82,.34]);
    }
    function card(sx,sy,w,h,face,yaw=0,z=1,roll=0,thick=.73,muted=false) {
      // The card rotates around its long axis. Its far edge lifts clear
      // of the table; at the midpoint only the laminated edge can be seen.
      const [x,y,,k]=cam.unproject(sx,sy,z);
      const a=w*k/2,b=h*k/(2*cam.sin);
      const depth=thick*k;
      const co=Math.cos(yaw),si=Math.sin(yaw),cr=Math.abs(Math.cos(roll));
      const sr=Math.sin(roll)*(roll>Math.PI/2 ? -1 : 1);
      const lift=a*Math.abs(sr)+depth*.5;
      const back=roll>Math.PI/2||face==null;
      const uv=back?atlas.rects.back:atlas.rects[face.suit*13+face.rank-2];
      const point=(u,v,t)=>[x+co*(u*a*cr+t*sr)-si*b*v,y+si*(u*a*cr+t*sr)+co*b*v,z+lift-u*a*sr+t*cr];
      const shade=.91+.09*cr;
      const color=tint(white,muted ? .58 : shade);
      patch(x+2,y+3,.26,a*1.2,b*1.17,yaw,5,[0,.02,.016,Math.max(.13,.52-z*.016)]);
      let last=corners.at(-1),l=point(last[0],last[1],depth*.5),bottom=point(last[0],last[1],-depth*.5);
      const ctr=point(0,0,depth*.5);
      for(const cur of corners){
        const [u,v]=cur,p=point(u,v,depth*.5),q=point(u,v,-depth*.5);
        items.quad(bottom,q,p,l,[.60,.51,.39,1],0,-1,-1,2,2,[1,.96,.83,1]);
        items.vertex(ctr,uv[0]+uv[2]*.5,uv[1]+uv[3]*.5,color,1);
        items.vertex(l,uv[0]+uv[2]*(last[0]+1)*.5,uv[1]+uv[3]*(last[1]+1)*.5,color,1);
        items.vertex(p,uv[0]+uv[2]*(u+1)*.5,uv[1]+uv[3]*(v+1)*.5,color,1);
        last=cur;l=p;bottom=q;
      }
    }
    function stack(sx,sy,radius,count,index,lift=0,opacity=1) {
      const [x,y,,k]=cam.unproject(sx,sy,.5);
      const r=radius*k,step=r*.31;
      const dealer=index<0;
      const color=dealer?[1,.925,.8,1]:palette[index];
      const uv=atlas.rects[dealer?'button':'chip'+index];
      patch(x+1,y+2,.32,r*1.39,r*1.43,0,6,tint(ink,1,opacity*.68));
      const base=.46+lift;
      const top=base+count*step;
      const center=[x,y,top];
      for(let i=0;i<32;i++) {
        const [u,v]=circle[i],[s,t]=circle[i+1];
        const p=[x+u*r,y+v*r,top],q=[x+s*r,y+t*r,top];
        if(v>=-.001||t>=-.001) {
          const edge=(!dealer&&i%4===0)?white:color;
          const shine=.72+.22*v-.24*u;
          const dark=tint(edge,shine*.54,opacity), bright=tint(edge,shine*1.32,opacity);
          for(let j=0;j<count;j++) {
            const z=base+step*j;
            items.quad([p[0],p[1],z],[q[0],q[1],z],[q[0],q[1],z+step],[p[0],p[1],z+step],dark,0,-1,-1,2,2,bright);
          }
        }
        const tintTop=opacity===1?white:[1,1,1,opacity];
        items.vertex(center,uv[0]+uv[2]*.5,uv[1]+uv[3]*.5,tintTop,1);
        items.vertex(p,uv[0]+uv[2]*(u+1)*.5,uv[1]+uv[3]*(v+1)*.5,tintTop,1);
        items.vertex(q,uv[0]+uv[2]*(s+1)*.5,uv[1]+uv[3]*(t+1)*.5,tintTop,1);
      }
    }
    return {resize,stamp,card,stack,slot,margin:(x,side)=>cam.margin(x,side),
      begin({back,felt,face}){
        items.used=0;
        let changed=false;
        if(currentBack!==back){
          gl.texSubImage2D(gl.TEXTURE_2D,0,6,1550,gl.RGBA,gl.UNSIGNED_BYTE,back.canvas||window.RiverArt.surface(back));
          currentBack=back;changed=true;
        }
        if(currentFace!==face){
          gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,gl.RGBA,gl.UNSIGNED_BYTE,atlas.faceRows(face));
          currentFace=face;changed=true;
        }
        if(currentFelt!==felt){
          gl.uniform1i(patterned,!!felt.canvas);
          if(felt.canvas&&currentFelt){
            gl.texSubImage2D(gl.TEXTURE_2D,0,256,1550,gl.RGBA,gl.UNSIGNED_BYTE,felt.canvas);
            changed=true;
          }
          gl.uniform3fv(feltEdge,rgb(felt.edge).slice(0,3));
          gl.uniform3fv(feltLight,rgb(felt.light).slice(0,3));
          gl.uniform3fv(leather,rgb(felt.rail).slice(0,3).map((v,i)=>v/baseRail[i]));
          currentFelt=felt;
        }
        if(changed)gl.generateMipmap(gl.TEXTURE_2D);
      },
      finish(){
        gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT);
        table.draw();items.send(true);items.draw();
      }
    };
  };
})();
