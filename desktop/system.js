const path=require('node:path');
const fs=require('node:fs');
const {spawn,execFileSync}=require('node:child_process');
const os=require('node:os');
const win=process.platform==='win32';
const root=path.resolve(__dirname,'..');
const home=path.resolve(process.env.BLUFF_HOME||(win?
  path.join(process.env.LOCALAPPDATA||os.homedir(),'Bluff'):
  path.join(process.env.XDG_DATA_HOME||path.join(os.homedir(),'.local/share'),'bluff')));
const tunnel=path.join(root,win?'cloudflared.exe':'cloudflared');
function open(url){
  if(process.argv.includes('--headless'))return;
  const child=spawn(win?path.join(process.env.SystemRoot,'explorer.exe'):'xdg-open',[url],
    {stdio:'ignore',detached:true,windowsHide:true});
  child.on('error',e=>console.error(e.message));
  child.unref();
}
function shortcuts(){
  if(win){
    execFileSync(path.join(root,'Bluff.exe'),['--shortcuts'],{windowsHide:true,timeout:15000});
    return;
  }
  const desktop=process.env.BLUFF_SHORTCUT_DIR||execFileSync('xdg-user-dir',['DESKTOP'],{encoding:'utf8'}).trim();
  if(!path.isAbsolute(desktop)||desktop===os.homedir()||/[\r\n]/.test(root))throw Error('未检测到桌面目录');
  const exe=path.join(root,'Bluff').replace(/["\x60$\\]/g,'\\$&').replaceAll('%','%%');
  for(const [name,arg] of [['THE RIVER',''],['进入牌桌','--game'],['游戏数据','--data']]){
    const file=path.join(desktop,'Bluff'+arg+'.desktop');
    const contents=['[Desktop Entry]','Type=Application','Terminal=false','Name='+name,
      'Exec="'+exe+'" '+arg,'Icon='+path.join(root,'desktop/icon.png'),''].join('\n');
    if(fs.lstatSync(file,{throwIfNoEntry:false})?.isSymbolicLink())throw Error('快捷方式路径冲突');
    fs.writeFileSync(file,contents,{mode:0o755});
    fs.chmodSync(file,0o755);
  }
}
module.exports={win,root,home,tunnel,open,shortcuts};
