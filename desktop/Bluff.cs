using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
class Bluff {
    static readonly string Root = AppDomain.CurrentDomain.BaseDirectory;
    static void Shortcut(string name, string args) {
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(Path.Combine(Environment.GetEnvironmentVariable("BLUFF_SHORTCUT_DIR") ?? Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), name+".lnk"));
        link.TargetPath = Application.ExecutablePath;
        link.WorkingDirectory = Root;
        link.Arguments = args;
        link.IconLocation = Application.ExecutablePath + ",0";
        link.Save();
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
