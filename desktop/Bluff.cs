using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;

// Preserve the native IShellLinkW vtable order. Persist with the Unicode file API.
[ComImport, Guid("00021401-0000-0000-C000-000000000046")]
class ShellLink {}
[ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellLinkW {
    void GetPath(); void GetIDList(); void SetIDList(); void GetDescription(); void SetDescription();
    void GetWorkingDirectory();
    void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string directory);
    void GetArguments();
    void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string args);
    void GetHotkey(); void SetHotkey(); void GetShowCmd(); void SetShowCmd(); void GetIconLocation();
    void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string path, int index);
    void SetRelativePath(); void Resolve();
    void SetPath([MarshalAs(UnmanagedType.LPWStr)] string path);
}
class Bluff {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static void Shortcut(string name, string args) {
        string folder = Environment.GetEnvironmentVariable("BLUFF_SHORTCUT_DIR") ?? Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
        var link = (IShellLinkW)new ShellLink();
        try {
            link.SetPath(Application.ExecutablePath);
            link.SetWorkingDirectory(Root);
            link.SetArguments(args);
            link.SetIconLocation(Application.ExecutablePath,0);
            ((IPersistFile)link).Save(Path.Combine(folder, name+".lnk"),true);
        } finally { Marshal.FinalReleaseComObject(link); }
    }
    [STAThread]
    static int Main(string[] args) {
        string mode = args.Length == 0 ? "" : args[0];
        try {
            if (mode == "--shortcuts") {
                Shortcut("THE RIVER", "");
                Shortcut("THE RIVER - 进入牌桌", "--game");
                Shortcut("THE RIVER - 游戏数据", "--data");
                return 0;
            }
            if(mode!="--game" && mode!="--data" && mode!="--headless") mode="";
            foreach (var file in new[]{"node.exe","desktop/main.js","desktop/panel.html","desktop/controller.js","node_modules/ws/package.json","node_modules/qrcode-generator/package.json"})
                if (!File.Exists(Path.Combine(Root,file))) throw new IOException("缺少 "+file+"，请完整解压发行包再启动。");
            var start = new ProcessStartInfo(Path.Combine(Root,"node.exe"),"desktop/main.js "+mode);
            start.WorkingDirectory = Root;
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.EnvironmentVariables.Remove("NODE_OPTIONS");
            start.EnvironmentVariables.Remove("NODE_PATH");
            using(var child = Process.Start(start)) {
                if(child.WaitForExit(1200) && child.ExitCode!=0) throw new IOException("启动失败，请检查运行组件和数据目录。");
            }
            return 0;
        } catch(Exception ex) {
            if(mode!="--shortcuts" && mode!="--headless") MessageBox.Show(ex.Message,"THE RIVER",MessageBoxButtons.OK,MessageBoxIcon.Error);
            return 1;
        }
    }
}
