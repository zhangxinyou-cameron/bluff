"""Build isolated x64 bundles on Windows or Linux. No player files are copied."""
import hashlib, json, os, shutil, struct, subprocess, sys, tarfile, tempfile, zipfile
from pathlib import Path

root = Path(__file__).resolve().parents[1]
out = root / 'dist'
out.mkdir(exist_ok=True)
cache = out / 'cache'
cache.mkdir(exist_ok=True)
version = json.loads((root / 'package.json').read_text(encoding='utf8'))['version']
node_url = 'https://nodejs.org/dist/v24.18.0/'
cf_url = 'https://github.com/cloudflare/cloudflared/releases/download/2026.10.5/'
files = ('access accounts hand-collections identity-http league-coins league-points leagues local-store '
         'match-stats operation-rating player-image poker-ai rating-model rating-titles room-extras '
         'room-manager server skin-shop snapshot-delta team-flags tunnel routes handoff').split()

def download(name, url, digest):
    dest = cache / name
    if not dest.exists() or hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
        subprocess.run(['curl.exe' if os.name=='nt' else 'curl','-fsSL','--retry','3','-o',dest,url],check=True)
    if hashlib.sha256(dest.read_bytes()).hexdigest() != digest:
        raise ValueError('Invalid download: '+name)
    return dest

def setup(app, win):
    app.mkdir(parents=True)
    for name in ['package.json','package-lock.json','LICENSE']+[n+'.js' for n in files]:
        shutil.copyfile(root/name,app/name)
    # Package only tracked resources from the repository, including in developer builds.
    assets = subprocess.check_output(['git','ls-files','-z','public','skins'],cwd=root).decode().split('\0')
    for name in filter(None,assets):
        dest = app/name
        dest.parent.mkdir(exist_ok=True,parents=True)
        shutil.copyfile(root/name,dest)
    (app/'desktop').mkdir()
    for name in ['main.js','system.js','controller.js','game.js','storage.js','panel.html','panel.js','panel.css','icon.png']:
        shutil.copyfile(root/'desktop'/name,app/'desktop'/name)
    shutil.copyfile(root/'desktop/README.txt',app/'README.txt')
    for name,url,digest in licenses:
        shutil.copyfile(download(name,url,digest),app/name)
    subprocess.run(['npm.cmd' if os.name=='nt' else 'npm','ci','--ignore-scripts','--no-audit','--no-fund',
                    '--omit=dev','--no-bin-links','--cpu=x64','--os='+('win32' if win else 'linux'),
                    '--libc=glibc','--registry=https://registry.npmjs.org'],cwd=app,check=True)
    if not (app/'node_modules/@img'/('sharp-win32-x64' if win else 'sharp-linux-x64')).is_dir():
        raise ValueError('missing native sharp')
    if win:
        shutil.copyfile(download('node.exe',node_url+'win-x64/node.exe','9a4eb5f1c29c6a2e93852ead46b999e284a6a5ca8bab4d4e241d587d025a52de'),app/'node.exe')
        shutil.copyfile(download('cloudflared.exe',cf_url+'cloudflared-windows-amd64.exe','db4e4c413612a0916f3e1679d3caaf376f94911952d163028fb726fb2e0516a9'),app/'cloudflared.exe')
        png=(app/'desktop/icon.png').read_bytes()
        ico=cache/'icon.ico'
        ico.write_bytes(struct.pack('<HHHBBBBHHII',0,1,1,0,0,0,0,1,32,len(png),22)+png)
        compiler=Path(os.environ['SystemRoot'])/'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
        subprocess.run([compiler,'/nologo','/codepage:65001','/target:winexe','/platform:x64',
                        '/win32icon:'+str(ico),'/out:'+str(app/'Bluff.exe'),root/'desktop/Bluff.cs'],check=True)
    else:
        archive=download('node.tar.xz',node_url+'node-v24.18.0-linux-x64.tar.xz','55aa7153f9d88f28d765fcdad5ae6945b5c0f98a36881703817e4c450fa76742')
        with tarfile.open(archive) as tar, (app/'node').open('wb') as exe:
            shutil.copyfileobj(tar.extractfile('node-v24.18.0-linux-x64/bin/node'),exe)
        shutil.copyfile(download('cloudflared',cf_url+'cloudflared-linux-amd64','e1bc0cf084fd9e590554fe769a86b1db46701c3f847a43d902f7b974a4e16298'),app/'cloudflared')
        (app/'Bluff').write_bytes((root/'desktop/Bluff').read_bytes().replace(b'\r\n',b'\n'))

def permissions(info):
    info.mode=0o755 if info.isdir() or Path(info.name).name in ('Bluff','node','cloudflared') else 0o644
    info.uid=info.gid=0
    info.uname=info.gname='root'
    return info

def pack(source,dest,name):
    with tarfile.open(dest,'w:gz',format=tarfile.GNU_FORMAT,compresslevel=5) as tar:
        tar.add(source,name,filter=permissions)

def ubuntu(work):
    tree=work/'tree'
    app=tree/'opt/bluff'
    setup(app,False)
    pack(app,out/'Bluff-Ubuntu-amd64.tar.gz','Bluff')
    entry=tree/'usr/share/applications/bluff.desktop'
    entry.parent.mkdir(parents=True)
    entry.write_text('[Desktop Entry]\nType=Application\nName=THE RIVER\nExec=/opt/bluff/Bluff\n'
                     'Icon=/opt/bluff/desktop/icon.png\nTerminal=false\nCategories=Game;CardGame;\n',newline='\n')
    ctrl=work/'meta'
    ctrl.mkdir()
    (ctrl/'control').write_text('Package: bluff\nVersion: '+version+'\nArchitecture: amd64\nMaintainer: THE RIVER Team <bluff@localhost>\n'
        'Depends: libc6 (>= 2.28), libstdc++6, libgcc-s1, openssh-client, xdg-utils, xdg-user-dirs, ca-certificates\n'
        'Section: games\nPriority: optional\nDescription: THE RIVER private poker server and local dashboard\n',newline='\n')
    (work/'debian-binary').write_bytes(b'2.0\n')
    pack(ctrl,work/'control.tar.gz','.')
    pack(tree,work/'data.tar.gz','.')
    with (out/'Bluff-Ubuntu-amd64.deb').open('wb') as deb:
        deb.write(b'!<arch>\n')
        for name in ['debian-binary','control.tar.gz','data.tar.gz']:
            f=work/name
            size=f.stat().st_size
            deb.write(f'{name:<16}{0:<12}{0:<6}{0:<6}{"100644":<8}{size:<10}\x60\n'.encode())
            with f.open('rb') as data: shutil.copyfileobj(data,deb)
            if size%2: deb.write(b'\n')

def windows(work):
    app=work/'Bluff'
    setup(app,True)
    with zipfile.ZipFile(out/'Bluff-Windows-x64.zip','w',compression=zipfile.ZIP_DEFLATED) as z:
        for f in app.rglob('*'):
            if f.is_file(): z.write(f,f.relative_to(work))

licenses=[
    ('node.LICENSE','https://raw.githubusercontent.com/nodejs/node/v24.18.0/LICENSE','148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5'),
    ('cloudflared.LICENSE','https://raw.githubusercontent.com/cloudflare/cloudflared/2026.10.5/LICENSE','58d1e17ffe5109a7ae296caafcadfdbe6a7d176f0bc4ab01e12a689b0499d8bd')]
with tempfile.TemporaryDirectory(dir=out) as folder:
    work=Path(folder)
    if sys.argv[1] in ('windows','all'):windows(work)
    if sys.argv[1] in ('ubuntu','all'):ubuntu(work)
